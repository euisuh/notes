import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from './markdown';
import { authenticate, decryptNotes, deriveKey, encryptNotes, fromB64, MAX_BACKUP_BYTES, MAX_NOTE_FIELD_LENGTH, mergeNotes, openBackup, SALT_KEY, serializeBackup, SESSION_KEY, toB64, validateImport, validateNotes, withVault } from './notes-crypto';
import { brand, useClock } from './site-chrome';

const STORE_KEY = 'ej_notes';
const ENC_STORE_KEY = 'ej_notes_enc';
const THEME_KEY = 'ej_theme';
const RECOVERY_PREFIX = 'ej_notes_recovery_';
const LAST_BACKUP_KEY = 'ej_notes_last_backup';
const PERSIST_KEY = 'ej_notes_persist';
let notesKey;
let root;

function redirectToCredential() {
  location.replace('/credential?service=notes');
}

async function signOut() {
  notesKey = null;
  root.unmount();
  try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
  try {
    await fetch('/notes/api/logout', {
      method: 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(2000),
    });
  } catch (e) {}
  redirectToCredential();
}

async function readNotes(key) {
  const blob = localStorage.getItem(ENC_STORE_KEY);
  return blob === null ? [] : decryptNotes(blob, key);
}

async function writeNotes(notes, key) {
  localStorage.setItem(ENC_STORE_KEY, await encryptNotes(notes, key));
}

function sameRevision(a, b) {
  return a?.updatedAt === b?.updatedAt && JSON.stringify(a) === JSON.stringify(b);
}

async function readRecoveryDrafts(notes, key) {
  const keys = [];
  for (const name of Object.keys(localStorage).filter((name) => name.startsWith(RECOVERY_PREFIX))) {
    try {
      const [draft] = await decryptNotes(localStorage.getItem(name), key);
      if (draft.id !== name) continue;
      if (!notes.some((note) => note.id === draft.id)) notes.unshift(draft);
      keys.push(name);
    } catch {
      // Keep unreadable drafts for recovery with their original password.
    }
  }
  return keys;
}

async function requestPersistence() {
  return navigator.locks.request(PERSIST_KEY, async () => {
    const status = localStorage.getItem(PERSIST_KEY);
    if (status !== null) return status === 'granted';
    let granted = false;
    try { granted = (await navigator.storage?.persist?.()) === true; } catch {}
    try { localStorage.setItem(PERSIST_KEY, granted ? 'granted' : 'denied'); } catch {}
    return granted;
  });
}

function Ico({ d, size = 16, sw = 1.7, className }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      {d.split('|').map((p, i) => <path key={i} d={p} />)}
    </svg>
  );
}

const IC = {
  pin: 'M12 17v5|M5 17h14|M8 3h8l-1 8 3 3v3H6v-3l3-3-1-8z',
  sun: 'M12 4V2|M12 22v-2|M4 12H2|M22 12h-2|M5 5l-1.4-1.4|M20.4 20.4 19 19|M5 19l-1.4 1.4|M20.4 3.6 19 5|M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  moon: 'M21 12.8A8.6 8.6 0 1 1 11.2 3 6.7 6.7 0 0 0 21 12.8z',
};

function noteTitle(note) {
  return (note.title || '').trim() || 'Untitled';
}

function wordCount(text) {
  return (text || '').trim().split(/\s+/).filter(Boolean).length;
}

function relativeTime(iso) {
  if (!iso) return 'just now';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 45000) return 'just now';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString('en-CA');
}

function savedTime(iso) {
  if (!iso) return 'not saved';
  return `last saved ${relativeTime(iso)}`;
}

function App({ initialNotes, initialNotice = '' }) {
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return saved === 'light' || saved === 'dark' ? saved : 'dark';
    } catch (e) {
      return 'dark';
    }
  });
  const [notes, setNotes] = useState(initialNotes);
  const [selectedId, setSelectedId] = useState(() => initialNotes[0]?.id || null);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState(null);
  const [saveState, setSaveState] = useState('idle');
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [shown, setShown] = useState(false);
  const saveTimer = useRef(null);
  const edit = useRef({ draft: null, base: null });
  const saving = useRef(null);
  const lastSaved = useRef(null);
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState(false);
  const [notice, setNotice] = useState(initialNotice);
  const [locking, setLocking] = useState(false);
  const [persistent, setPersistent] = useState(null);
  const [lastBackup, setLastBackup] = useState(() => Date.parse(localStorage.getItem(LAST_BACKUP_KEY)));
  const importInput = useRef(null);
  const titleRef = useRef(null);
  const clock = useClock();
  const backupDays = Math.floor((Date.now() - lastBackup) / 86400000);

  useEffect(() => { void requestPersistence().then(setPersistent, () => setPersistent(false)); }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
  }, [theme]);

  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const sortedNotes = useMemo(() => {
    return [...notes].sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0);
    });
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sortedNotes;
    return sortedNotes.filter((n) => `${n.title || ''}\n${n.body || ''}`.toLowerCase().includes(q));
  }, [query, sortedNotes]);

  function loadDraft(note) {
    edit.current = { draft: note, base: note };
    setSelectedId(note?.id ?? null);
    setDraft(note);
    setDeleteConfirm(false);
    setSaveState('idle');
  }

  useEffect(() => {
    loadDraft(initialNotes[0] ?? null);
  }, [initialNotes]);

  function updateFromStorage(current) {
    setNotes(current);
    const { draft, base } = edit.current;
    if (draft === base) {
      const selected = current.find((note) => note.id === draft?.id) ?? current[0] ?? null;
      if (!sameRevision(selected, draft)) loadDraft(selected);
    }
  }

  async function flush(key = notesKey) {
    clearTimeout(saveTimer.current);
    while (saving.current) {
      if (!await saving.current) return false;
    }
    const { draft, base } = edit.current;
    if (!key || draft === base) return true;
    setSaveState('pending');
    saving.current = withVault(async () => {
      const current = await readNotes(key);
      const stored = current.find((note) => note.id === draft.id);
      const conflict = !sameRevision(stored, base);
      const saved = {
        ...draft,
        id: conflict ? crypto.randomUUID() : draft.id,
        title: conflict ? noteTitle(draft) + ' (conflict copy)' : draft.title,
        updatedAt: new Date().toISOString(),
      };
      const next = [saved, ...current.filter((note) => note.id !== saved.id)];
      await writeNotes(next, key);
      lastSaved.current = { draft, saved };
      const latest = edit.current.draft;
      const newer = latest !== draft;
      const nextDraft = newer ? { ...latest, id: saved.id } : saved;
      edit.current = { draft: nextDraft, base: saved };
      setDraft(nextDraft);
      setSelectedId(saved.id);
      setNotes(next);
      setSaveState(newer ? 'pending' : 'saved');
      if (conflict) setNotice('Another tab changed this note. Your edits were saved as a conflict copy.');
      return true;
    }).catch((error) => {
      console.error('notes: save failed', error);
      setSaveState('error');
      return false;
    }).finally(() => { saving.current = null; });
    return saving.current;
  }

  async function lock() {
    if (busy.current) return;
    busy.current = true;
    setLocking(true);
    try {
      const done = await Promise.race([
        flush(),
        new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
      ]);
      const { draft, base } = edit.current;
      if (!done && draft !== base) {
        const id = RECOVERY_PREFIX + crypto.randomUUID();
        const copy = { ...draft, id, title: noteTitle(draft) + ' (recovered draft)', updatedAt: new Date().toISOString() };
        localStorage.setItem(id, await encryptNotes([copy], notesKey));
      }
      await signOut();
    } catch (error) {
      console.error('notes: could not preserve draft', error);
      busy.current = false;
      setLocking(false);
      setNotice('Could not lock because the draft could not be saved. Your draft is still open.');
    }
  }

  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === 'hidden') void flush(); };
    const onPageHide = () => { void flush(); };
    const onPageShow = (event) => { if (event.persisted) location.reload(); };
    const onStorage = (event) => {
      if (event.storageArea !== localStorage || (event.key !== ENC_STORE_KEY && event.key !== null)) return;
      void withVault(async () => {
        if (notesKey) updateFromStorage(await readNotes(notesKey));
      }).catch(() => setNotice('Stored notes could not be read.'));
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('storage', onStorage);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('storage', onStorage);
      clearTimeout(saveTimer.current);
    };
  }, []);

  function updateDraft(patch) {
    if (busy.current || !edit.current.draft) return;
    const next = { ...edit.current.draft, ...patch };
    edit.current.draft = next;
    setDraft(next);
    setDeleteConfirm(false);
    setSaveState('pending');
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flush(), 800);
  }

  async function afterSave(operation) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setNotice('');
    try {
      if (await flush()) await operation();
    } catch (error) {
      console.error('notes: operation failed', error);
      setNotice(`Operation failed. Stored notes were left untouched. ${error.message}`);
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  function createNote() {
    void afterSave(() => withVault(async () => {
      const now = new Date().toISOString();
      const note = { id: crypto.randomUUID(), title: '', body: '', pinned: false, createdAt: now, updatedAt: now };
      const next = [note, ...await readNotes(notesKey)];
      await writeNotes(next, notesKey);
      setNotes(next);
      loadDraft(note);
      requestAnimationFrame(() => titleRef.current?.focus());
    }));
  }

  function selectNote(id) {
    if (id === selectedId) return;
    void afterSave(() => withVault(async () => {
      const current = await readNotes(notesKey);
      setNotes(current);
      loadDraft(current.find((note) => note.id === id) ?? current[0] ?? null);
    }));
  }

  function deleteNote() {
    if (!deleteConfirm) {
      setDeleteConfirm(true);
      return;
    }
    const { draft: requested, base } = edit.current;
    if (!base) return;
    void afterSave(() => withVault(async () => {
      const current = await readNotes(notesKey);
      const stored = current.find((note) => note.id === base.id);
      const saved = lastSaved.current;
      const expected = saved?.draft === requested && saved.saved.id === base.id ? saved.saved : base;
      if (!sameRevision(stored, expected)) {
        updateFromStorage(current);
        setDeleteConfirm(false);
        setNotice('This note changed since you requested deletion. Review it before deleting.');
        return;
      }
      const next = current.filter((note) => note.id !== base.id);
      await writeNotes(next, notesKey);
      setNotes(next);
      loadDraft(next[0] ?? null);
    }));
  }

  function exportNotes(encrypted) {
    void afterSave(() => withVault(async () => {
      const current = await readNotes(notesKey);
      let data = JSON.stringify(validateImport(current));
      if (encrypted) {
        const salt = localStorage.getItem(SALT_KEY);
        if (salt === null || fromB64(salt).length !== 16) throw new Error('Invalid vault salt');
        data = serializeBackup(await encryptNotes(current, notesKey), salt);
      }
      const file = new Blob([data], { type: 'application/json' });
      if (file.size > MAX_BACKUP_BYTES) throw new Error('Backup exceeds the 8 MiB file limit.');
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${encrypted ? 'notes-vault' : 'notes'}-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const exportedAt = new Date().toISOString();
      setLastBackup(Date.parse(exportedAt));
      try { localStorage.setItem(LAST_BACKUP_KEY, exportedAt); } catch {}
    }));
  }

  function importNotes(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    void afterSave(async () => {
      let incoming;
      try {
        if (file.size > MAX_BACKUP_BYTES) throw new Error('Backup exceeds the 8 MiB file limit.');
        const data = JSON.parse(await file.text());
        if (data?.format === 'notes-vault') {
          const passphrase = prompt('Enter the password used to export this vault');
          if (passphrase === null) return;
          incoming = await openBackup(data, passphrase);
        } else {
          incoming = validateImport(data);
        }
      } catch (error) {
        setNotice(`Backup could not be imported. ${error.message}`);
        return;
      }

      await withVault(async () => {
        const current = await readNotes(notesKey);
        const { notes: next, counts } = mergeNotes(current, incoming);
        await writeNotes(next, notesKey);
        updateFromStorage(next);
        setNotice(`Backup imported. ${counts.added} added, ${counts.overwritten} overwritten, ${counts.copied} copied.`);
      });
    });
  }

  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');
  if (locking) return <main className="wrap"><p role="status">Locking notes…</p></main>;

  return (
    <>
      <div className="topbar">
        <div className="topbar-inner">
          <span className="dot"></span>
          <a className="brand" href="/">{brand}</a>
          <span className="spacer"></span>
          <button className="mini-btn" onClick={lock} disabled={working} title="Sign out and forget the key in this tab">lock</button>
          <button className="theme-toggle" onClick={toggleTheme}
            title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
            <Ico d={theme === 'dark' ? IC.sun : IC.moon} size={14} sw={1.6} />
          </button>
          <span className="clock">{clock}</span>
        </div>
      </div>

      <main className={'wrap reveal' + (shown ? ' in' : '')}>
        <section className="hero">
          <div className="kicker">private workspace</div>
          <h1><span className="accent">Notes</span>.<br/><span className="ser">capture, search, pin</span>.</h1>
          <p className="lede"><b>Local scratchpad</b> for quick Markdown notes, encrypted and stored on this browser.</p>
        </section>

        <input
          className="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="search notes"
          aria-label="Search notes"
        />

        <div className="note-actions">
          <button className="mini-btn" disabled={working} onClick={() => exportNotes(true)}>export encrypted backup</button>
          <button className="mini-btn" disabled={working} onClick={() => exportNotes(false)}>export plaintext JSON</button>
          <button className="mini-btn" disabled={working} onClick={() => importInput.current.click()}>import backup</button>
          <input type="file" hidden ref={importInput} accept=".json,application/json" onChange={importNotes} />
        </div>
        {notice && <p role="status">{notice}</p>}
        {persistent === false && <p>Persistent storage is unavailable. The browser may evict your notes.</p>}
        {notes.length > 0 && !Number.isFinite(backupDays) && <p>No backup exported yet.</p>}
        {notes.length > 0 && backupDays >= 7 && <p>No backup exported in {backupDays} days.</p>}

        <section className="notes-shell">
          <aside className="note-list" aria-label="Notes list">
            <button className="new-note" onClick={createNote} disabled={working}>+ new note</button>
            {notes.length === 0 ? (
              <div className="empty">No notes yet. Press [+ new note] to start.</div>
            ) : filteredNotes.length === 0 ? (
              <div className="empty">No matching notes.</div>
            ) : filteredNotes.map((note) => (
              <button
                key={note.id}
                className={'note-row' + (note.id === selectedId ? ' active' : '') + (note.pinned ? ' pinned' : '')}
                onClick={() => selectNote(note.id)} disabled={working}>
                <span>
                  <span className="note-title">{noteTitle(note)}</span>
                  <span className="note-time">{relativeTime(note.updatedAt)}</span>
                </span>
                <Ico d={IC.pin} size={15} className="pin" />
              </button>
            ))}
          </aside>

          {draft ? (
            <article className="editor" aria-label="Note editor">
              <input
                ref={titleRef}
                readOnly={working}
                className="title-input"
                maxLength={MAX_NOTE_FIELD_LENGTH}
                value={draft.title}
                onChange={(e) => updateDraft({ title: e.target.value })}
                placeholder="Untitled"
                aria-label="Note title"
              />
              {preview
                ? <div className="body-input markdown-preview" aria-label="Markdown preview"><Markdown text={draft.body} /></div>
                : <textarea
                readOnly={working}
                className="body-input"
                maxLength={MAX_NOTE_FIELD_LENGTH}
                value={draft.body}
                onChange={(e) => updateDraft({ body: e.target.value })}
                placeholder="Write here..."
                aria-label="Note body"
              />}
              <footer className="editor-foot">
                <button className={'mini-btn' + (draft.pinned ? ' active' : '')} disabled={working} onClick={() => { updateDraft({ pinned: !draft.pinned }); void flush(); }}>
                  {draft.pinned ? 'pinned' : 'pin'}
                </button>
                <button className={'mini-btn danger' + (deleteConfirm ? ' confirm' : '')} disabled={working} onClick={deleteNote}>
                  {deleteConfirm ? 'confirm delete' : 'delete'}
                </button>
                <button className="mini-btn" onClick={() => setPreview(!preview)}>{preview ? 'edit' : 'preview'}</button>
                {saveState === 'error' && <button className="mini-btn" onClick={() => void flush()}>retry save</button>}
                <span className="foot-spacer"></span>
                <span>{wordCount(draft.body)} words</span>
                <span className={'save-state ' + saveState}>{saveState === 'pending' ? 'saving...' : saveState === 'saved' ? 'saved' : saveState === 'error' ? 'save failed' : savedTime(draft.updatedAt)}</span>
              </footer>
            </article>
          ) : (
            <div className="blank-editor">No notes yet. Press [+ new note] to start.</div>
          )}
        </section>
      </main>
    </>
  );
}

function Locked({ recover, title = 'could not be decrypted', message }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const rotate = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const credentials = new FormData(form);
    const previous = prompt('Enter the previous password');
    if (previous === null) return;
    form.reset();
    setError('');
    setBusy(true);
    try {
      await recover(previous, credentials.get('username').trim(), credentials.get('password'));
    } catch (error) {
      console.error('notes: recovery failed', error);
      setError('Could not open or save the vault. Stored notes were left untouched.');
      setBusy(false);
    }
  };
  return (
    <main className="wrap reveal in">
      <section className="hero">
        <div className="kicker">locked</div>
        <h1><span className="accent">Notes</span> {title}.</h1>
        <p className="lede">{message} Stored notes were left untouched.</p>
        <button className="mini-btn" onClick={() => signOut()} disabled={busy}>sign out</button>
        {recover && <form onSubmit={rotate}>
          <p>Re-enter your current login before using the previous password.</p>
          <label>Current username <input name="username" autoComplete="username" required disabled={busy} /></label>
          <label>Current password <input name="password" type="password" autoComplete="current-password" required disabled={busy} /></label>
          <button className="mini-btn" disabled={busy}>use previous password</button>
        </form>}
        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  );
}

async function boot() {
  root = createRoot(document.getElementById('root'));
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) { redirectToCredential(); return; }
    notesKey = await crypto.subtle.importKey('raw', fromB64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
  } catch (error) {
    redirectToCredential();
    return;
  }

  let migrating = false;
  let initialNotice = '';
  try {
    const notes = await withVault(async () => {
      const blob = localStorage.getItem(ENC_STORE_KEY);
      const legacy = localStorage.getItem(STORE_KEY);
      if (legacy === null) {
        const current = blob === null ? [] : await decryptNotes(blob, notesKey);
        const restored = [...current];
        const keys = await readRecoveryDrafts(restored, notesKey);
        if (!keys.length) return current;
        try {
          await writeNotes(restored, notesKey);
          for (const name of keys) localStorage.removeItem(name);
          initialNotice = 'Unsaved edits were restored as recovered drafts.';
          return restored;
        } catch {
          initialNotice = 'Recovered drafts could not be saved. They remain encrypted for the next unlock.';
          return current;
        }
      }
      migrating = true;
      const original = validateNotes(JSON.parse(legacy));
      if (blob !== null) {
        const existing = await decryptNotes(blob, notesKey);
        if (JSON.stringify(existing) !== JSON.stringify(original)) throw new Error('Migration data differs');
      } else {
        const encrypted = await encryptNotes(original, notesKey);
        try {
          localStorage.setItem(ENC_STORE_KEY, encrypted);
          const verified = await decryptNotes(localStorage.getItem(ENC_STORE_KEY), notesKey);
          if (JSON.stringify(verified) !== JSON.stringify(original)) throw new Error('Migration data differs');
        } catch (error) {
          if (localStorage.getItem(ENC_STORE_KEY) === encrypted) localStorage.removeItem(ENC_STORE_KEY);
          throw error;
        }
      }
      localStorage.removeItem(STORE_KEY);
      return original;
    });
    root.render(<App initialNotes={notes} initialNotice={initialNotice} />);
  } catch (error) {
    console.error('notes: vault could not be opened', error);
    const recover = !migrating && (async (previous, id, password) => {
      const response = await authenticate(id, password);
      if (!response.ok) throw new Error('Current credentials could not be verified');
      await withVault(async () => {
        const salt = fromB64(localStorage.getItem(SALT_KEY));
        const blob = localStorage.getItem(ENC_STORE_KEY);
        if (salt.length !== 16 || blob === null) throw new Error('Vault unavailable');
        const oldKey = await deriveKey(previous, salt);
        const original = await decryptNotes(blob, oldKey);
        const keys = await readRecoveryDrafts(original, oldKey);
        const destination = await deriveKey(password, salt, true);
        const raw = await crypto.subtle.exportKey('raw', destination);
        const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
        const encrypted = await encryptNotes(original, key);
        sessionStorage.setItem(SESSION_KEY, toB64(raw));
        localStorage.setItem(ENC_STORE_KEY, encrypted);
        notesKey = key;
        for (const name of keys) localStorage.removeItem(name);
        root.render(<App initialNotes={original} />);
      });
    });
    root.render(<Locked recover={recover} title={migrating ? 'migration paused' : undefined}
      message={migrating ? 'Existing plaintext notes could not be verified and migrated. Editing is disabled.'
        : 'The passphrase does not match, the data is corrupt, or storage is unavailable.'} />);
  }
}

boot();
