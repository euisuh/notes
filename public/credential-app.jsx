import React, { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { deriveKey, fromB64, SALT_KEY, SESSION_KEY, toB64, withVault } from './notes-crypto';

const service = new URLSearchParams(location.search).get('service');

async function deriveNotesKey(passphrase) {
  const salt = await withVault(() => {
    const existing = localStorage.getItem(SALT_KEY);
    if (existing !== null) return fromB64(existing);
    if (localStorage.getItem('ej_notes_enc') !== null) throw new Error('Missing encryption salt');
    const fresh = crypto.getRandomValues(new Uint8Array(16));
    localStorage.setItem(SALT_KEY, toB64(fresh));
    return fresh;
  });
  const key = await deriveKey(passphrase, salt, true);
  sessionStorage.setItem(SESSION_KEY, toB64(await crypto.subtle.exportKey('raw', key)));
}

/* ───────── service registry ───────── */
const SVC = {
  name: 'Notes',
  kind: 'Scratchpad',
  glyph: 'NTS',
  tone: '#c9b8ff',
  headline: <>Your <span className="accent">scratchpad</span>.</>,
  sub: <>fast markdown<span className="ser"> notes</span>.</>,
  lede: <><b>Console passphrase</b> required to access your notes.</>,
  guestHint: 'Notes are private. No guest access.',
  redirect: async (id, pw) => {
    let res;
    try {
      res = await fetch('/notes/api/auth', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, password: pw }),
      });
    } catch (e) {
      return 'Could not reach auth server. Try again.';
    }
    if (res.status === 429) return 'Too many attempts. Wait a minute and try again.';
    if (res.status >= 500) return 'Authentication is unavailable. Try again shortly.';
    if (!res.ok) return 'Incorrect credentials.';
    // The server has set the HttpOnly session cookie. Now derive the
    // note-encryption key from the same passphrase; it stays in this tab.
    try {
      await deriveNotesKey(pw);
    } catch (e) {
      return 'Signed in, but this browser could not derive the encryption key.';
    }
    location.href = '/notes';
  },
};

/* ───────── icons ───────── */
function Ico({ d, size = 16, sw = 1.7, style }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" style={style} aria-hidden="true">
      {d.split('|').map((p, i) => <path key={i} d={p} />)}
    </svg>
  );
}
const IC = {
  arrow:  'M5 12h14|M13 6l6 6-6 6',
  eye:    'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z|M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94|M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19|M1 1l22 22',
  sun:    'M12 4V2|M12 22v-2|M4 12H2|M22 12h-2|M5 5l-1.4-1.4|M20.4 20.4 19 19|M5 19l-1.4 1.4|M20.4 3.6 19 5|M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  moon:   'M21 12.8A8.6 8.6 0 1 1 11.2 3 6.7 6.7 0 0 0 21 12.8z',
};

function useClock() {
  const [t, setT] = useState('');
  useEffect(() => {
    const fmt = () => {
      const d = new Date();
      const kst = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
      const utc = d.toLocaleTimeString('en-GB', { hour12: false, timeZone: 'UTC' });
      setT(`${kst} KST · ${utc} UTC`);
    };
    fmt();
    const id = setInterval(fmt, 1000);
    return () => clearInterval(id);
  }, []);
  return t;
}

function App() {
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('ej_theme') || 'dark'; } catch (e) { return 'dark'; }
  });
  const accent = '#7dd3fc';

  const [identifier, setIdentifier] = useState('');
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => { const id = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(id); }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.setProperty('--accent', accent);
    try { localStorage.setItem('ej_theme', theme); } catch (e) {}
  }, [theme, accent]);

  const clock = useClock();
  const toggleTheme = () => setTheme((t) => t === 'dark' ? 'light' : 'dark');
  const submit = async (e) => {
    e.preventDefault();
    const id = identifier.trim();
    if (!id || !pw) { setErr('Username and password required.'); return; }
    setErr(''); setBusy(true);
    const errMsg = await SVC.redirect(id, pw);
    if (errMsg) { setErr(errMsg); setBusy(false); }
  };

  return (
    <>
      {/* topbar */}
      <div className="topbar">
        <div className="topbar-inner">
          <span className="dot"></span>
          <a className="brand" href="/">EUISUH.JEONG</a>
          <span className="spacer"></span>
          <button className="theme-toggle" onClick={toggleTheme}
            title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
            <Ico d={theme === 'dark' ? IC.sun : IC.moon} size={14} sw={1.6} />
          </button>
          <span className="clock">{clock}</span>
        </div>
      </div>

      {/* credential form */}
      <div className="cred-wrap" style={{
        opacity: shown ? 1 : 0,
        transform: shown ? 'none' : 'translateY(12px)',
        transition: 'opacity .5s ease, transform .5s ease',
      }}>
        <div className="cred-inner">
          {/* service badge */}
          <div className="svc-badge">
            <span className="svc-tile" style={{
              background: `color-mix(in oklab, ${SVC.tone} 18%, transparent)`,
              color: SVC.tone, border: `1px solid color-mix(in oklab, ${SVC.tone} 35%, transparent)`,
            }}>{SVC.glyph}</span>
            {SVC.name} · {SVC.kind}
          </div>

          {/* hero text */}
          <div className="kicker">operator access</div>
          <h1 className="cred-h1">{SVC.headline}<br />{SVC.sub}</h1>
          <p className="cred-lede">{SVC.lede}</p>

          {/* form */}
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <span className="cred-label">Username or Email</span>
              <input className="cred-input" type="text" value={identifier}
                placeholder="username or you@email.com" autoComplete="username"
                onChange={(e) => { setIdentifier(e.target.value); setErr(''); }} />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <span className="cred-label">Password</span>
              <div style={{ position: 'relative' }}>
                <input className="cred-input" style={{ paddingRight: 50 }}
                  type={show ? 'text' : 'password'} value={pw}
                  placeholder="••••••••" autoComplete="current-password"
                  onChange={(e) => { setPw(e.target.value); setErr(''); }} />
                <button type="button" onClick={() => setShow((s) => !s)}
                  aria-label="Toggle password" style={{
                    position: 'absolute', right: 6, top: 6,
                    width: 36, height: 36, border: 'none', background: 'transparent',
                    color: 'var(--text-dim)', borderRadius: 8, display: 'grid', placeItems: 'center',
                  }}>
                  <Ico d={show ? IC.eyeOff : IC.eye} size={17} />
                </button>
              </div>
            </label>

            {err && <div className="cred-err">⚠ {err}</div>}

            <button type="submit" className="cred-btn-primary" disabled={busy}>
              {busy
                ? 'AUTHENTICATING...'
                : <><span>UNLOCK {SVC.name.toUpperCase()}</span> <Ico d={IC.arrow} size={16} sw={2} /></>}
            </button>
          </form>

          <p className="cred-hint">{SVC.guestHint}</p>
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')).render(service === 'notes' || service === null
  ? <App />
  : <main className="cred-wrap"><p role="alert">Unknown service.</p><a href="/credential">Open Notes login</a></main>);
