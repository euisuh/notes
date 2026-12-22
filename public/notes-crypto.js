export function toB64(buf) {
  const bytes = new Uint8Array(buf);
  let encoded = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    encoded += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(encoded);
}

export const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const SALT_KEY = 'ej_notes_salt';
export const SESSION_KEY = 'ej_notes_key';
export const MAX_BACKUP_BYTES = 8 * 1024 * 1024;
export const MAX_NOTE_FIELD_LENGTH = 1024 * 1024;
export const withVault = (operation) => navigator.locks.request('ej_notes_enc', operation);

export const authenticate = (id, password) => fetch('/notes/api/auth', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id, password }),
});

export async function deriveKey(passphrase, salt, extractable = false) {
  const base = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt']);
}

export function validateNotes(notes) {
  if (!Array.isArray(notes)) throw new Error('Expected a notes array');
  const ids = new Set();
  for (const note of notes) {
    if (!note || typeof note.id !== 'string' || !note.id || ids.has(note.id) ||
        typeof note.title !== 'string' || typeof note.body !== 'string' ||
        (note.pinned !== undefined && typeof note.pinned !== 'boolean') ||
        ['createdAt', 'updatedAt'].some((field) =>
          note[field] !== undefined && (typeof note[field] !== 'string' || !Number.isFinite(Date.parse(note[field]))))) {
      throw new Error('Invalid or duplicate note');
    }
    ids.add(note.id);
  }
  return notes;
}

export function validateImport(notes) {
  if (Array.isArray(notes) && notes.length > 10000) throw new Error('Backup exceeds the note count limit.');
  validateNotes(notes);
  if (notes.some((note) => Object.values(note).some(
    (value) => typeof value === 'string' && value.length > MAX_NOTE_FIELD_LENGTH))) {
    throw new Error('Backup exceeds the field size limit.');
  }
  return notes;
}

function timestamp(note) {
  return note.updatedAt || note.createdAt ? Date.parse(note.updatedAt || note.createdAt) : -Infinity;
}

export function mergeNotes(current, incoming) {
  const merged = new Map(current.map((note) => [note.id, note]));
  const counts = { added: 0, overwritten: 0, copied: 0 };
  for (const note of incoming) {
    const existing = merged.get(note.id);
    if (!existing) {
      merged.set(note.id, note);
      counts.added++;
    } else if (timestamp(note) > timestamp(existing)) {
      merged.set(note.id, note);
      counts.overwritten++;
    } else if (note.title !== existing.title || note.body !== existing.body || !!note.pinned !== !!existing.pinned) {
      const id = crypto.randomUUID();
      const title = note.title.trim() || 'Untitled';
      merged.set(id, { ...note, id, title: title + ' (import copy)' });
      counts.copied++;
    }
  }
  return { notes: validateImport([...merged.values()]), counts };
}

export function serializeBackup(blob, salt) {
  return JSON.stringify({ format: 'notes-vault', version: 1, salt, blob: JSON.parse(blob) });
}

export async function openBackup(data, passphrase) {
  if (data?.format !== 'notes-vault' || data.version !== 1 || typeof data.salt !== 'string') {
    throw new Error('Invalid vault backup.');
  }
  const salt = fromB64(data.salt);
  if (salt.length !== 16) throw new Error('Invalid vault salt.');
  const key = await deriveKey(passphrase, salt);
  try {
    return validateImport(await decryptNotes(JSON.stringify(data.blob), key));
  } catch (error) {
    if (error.name === 'OperationError') {
      throw new Error('Wrong password for this backup, or its ciphertext is damaged.');
    }
    throw error;
  }
}

export async function encryptNotes(notes, key) {
  const plaintext = new TextEncoder().encode(JSON.stringify(validateImport(notes)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const blob = { v: 1, iv: toB64(iv), ct: '' };
  const overhead = serializeBackup(JSON.stringify(blob), 'A'.repeat(24)).length;
  // AES-GCM appends a 16-byte tag before Base64 encoding.
  if (overhead + 4 * Math.ceil((plaintext.length + 16) / 3) > MAX_BACKUP_BYTES) {
    throw new Error('Backup exceeds the 8 MiB file limit.');
  }
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return JSON.stringify({ ...blob, ct: toB64(ct) });
}

export async function decryptNotes(blob, key) {
  const { v, iv, ct } = JSON.parse(blob);
  if (v !== 1 || typeof iv !== 'string' || typeof ct !== 'string' || fromB64(iv).length !== 12) {
    throw new Error('Invalid encrypted notes');
  }
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct));
  return validateNotes(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pt)));
}
