import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { MAX_BACKUP_BYTES, openBackup } from '../public/notes-crypto.js';

try {
  const [path, format, noteId, ...extra] = process.argv.slice(2);
  if (!path || (format !== undefined && (format !== '--markdown' || !noteId)) || extra.length || process.stdin.isTTY) {
    throw new Error('Usage: supply the password on stdin and run node scripts/decrypt-vault.mjs <backup.json> [--markdown <note-id>]');
  }
  const file = await open(path);
  let data;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_BACKUP_BYTES) throw new Error('Expected a backup file of at most 8 MiB.');
    const buffer = Buffer.alloc(MAX_BACKUP_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_BACKUP_BYTES) throw new Error('Backup exceeds the 8 MiB file limit.');
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
  } finally {
    await file.close();
  }

  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  try {
    const { value: password, done } = await input[Symbol.asyncIterator]().next();
    if (done) throw new Error('No password supplied on stdin.');
    const notes = await openBackup(data, password);
    if (format === '--markdown') {
      const note = notes.find(({ id }) => id === noteId);
      if (!note) throw new Error('No note found with that ID.');
      process.stdout.write(note.body);
    } else {
      process.stdout.write(JSON.stringify(notes, null, 2) + '\n');
    }
  } finally {
    input.close();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
