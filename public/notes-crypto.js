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
export const withVault = (operation) => navigator.locks.request('ej_notes_enc', operation);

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

export async function encryptNotes(notes, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key,
    new TextEncoder().encode(JSON.stringify(notes)));
  return JSON.stringify({ v: 1, iv: toB64(iv), ct: toB64(ct) });
}

export async function decryptNotes(blob, key) {
  const { v, iv, ct } = JSON.parse(blob);
  if (v !== 1 || typeof iv !== 'string' || typeof ct !== 'string' || fromB64(iv).length !== 12) {
    throw new Error('Invalid encrypted notes');
  }
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct));
  return validateNotes(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pt)));
}
