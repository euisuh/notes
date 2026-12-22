import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deriveKey, encryptNotes, MAX_BACKUP_BYTES, MAX_NOTE_FIELD_LENGTH, mergeNotes, openBackup, serializeBackup, toB64, validateImport } from '../public/notes-crypto.js';

const note = { id: 'one', title: 'Title', body: 'local', updatedAt: '2026-01-01T00:00:00Z' };

test('imports new and newer notes and preserves conflicting equal or older content', () => {
  const { updatedAt, ...fields } = note;
  const current = [note, { ...note, id: 'two' }, { ...note, id: 'three' }, { ...note, id: 'four' }];
  const incoming = [
    { ...fields, body: 'equal time', updatedAt: '2026-01-01T01:00:00+01:00' },
    { ...note, id: 'two', body: 'older', updatedAt: '2025-12-31T23:59:59Z' },
    { ...note, id: 'three', body: 'newer', updatedAt: '2026-01-01T00:00:01Z' },
    { ...note, id: 'four', updatedAt: '2026-01-01T00:00:00.000Z' },
    { ...fields, id: 'new' },
  ];
  const { notes, counts } = mergeNotes(current, incoming);
  assert.deepEqual(counts, { added: 1, overwritten: 1, copied: 2 });
  assert.equal(notes.find(({ id }) => id === 'three').body, 'newer');
  assert.deepEqual(notes.filter(({ title }) => title.endsWith('(import copy)')).map(({ body }) => body),
    ['equal time', 'older']);
});

test('rejects invalid dates, duplicate IDs and oversized imports', () => {
  assert.throws(() => validateImport([note, note]), /duplicate/);
  assert.throws(() => validateImport([{ ...note, updatedAt: 'bad date' }]), /Invalid/);
  assert.throws(() => validateImport([{ ...note, body: 'x'.repeat(1024 * 1024 + 1) }]), /field size/);
  assert.throws(() => validateImport(Array.from({ length: 10001 }, (_, id) => ({ ...note, id: String(id) }))), /count/);
});

test('round-trips note count and field limits and refuses oversized vault writes', async () => {
  const salt = new Uint8Array(16);
  const key = await deriveKey('round trip test', salt);
  const records = Array.from({ length: 10000 }, (_, id) => ({ id: String(id), title: '', body: '' }));
  records[0].body = 'é'.repeat(MAX_NOTE_FIELD_LENGTH);
  const backup = serializeBackup(await encryptNotes(records, key), toB64(salt));
  assert.ok(Buffer.byteLength(backup) <= MAX_BACKUP_BYTES);
  assert.deepEqual(await openBackup(JSON.parse(backup), 'round trip test'), records);
  assert.throws(() => mergeNotes(records, [note]), /count/);
  await assert.rejects(encryptNotes([...records, note], key), /count/);
  await assert.rejects(encryptNotes([{ ...note, body: records[0].body + 'x' }], key), /field size/);
  await assert.rejects(encryptNotes(records.slice(0, 4).map((record) => ({
    ...record, body: records[0].body,
  })), key), /8 MiB/);
});

test('recovers a v1 vector offline and fails without producing plaintext for a wrong password', async () => {
  const path = fileURLToPath(new URL('./fixtures/vault-v1.json', import.meta.url));
  const backup = JSON.parse(readFileSync(path, 'utf8'));
  const expected = [{ id: 'vector', title: 'Recovery', body: 'Offline ✓' }];
  assert.equal((await openBackup(backup, 'notes test fixture'))[0].body, expected[0].body);
  const args = ['scripts/decrypt-vault.mjs', path];
  const run = (input) => spawnSync(process.execPath, args, { input, encoding: 'utf8' });
  const success = run('notes test fixture\n');
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(JSON.parse(success.stdout), expected);
  const failure = run('wrong\n');
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, '');
  assert.match(failure.stderr, /Wrong password for this backup/);
  assert.equal(run('').status, 1);
});

test('recovers one note as Markdown and fails on unknown IDs', () => {
  const path = fileURLToPath(new URL('./fixtures/vault-v1.json', import.meta.url));
  const run = (id, password = 'notes test fixture') => spawnSync(process.execPath, [
    'scripts/decrypt-vault.mjs', path, '--markdown', id,
  ], { input: password + '\n', encoding: 'utf8' });
  const success = run('vector');
  assert.equal(success.status, 0, success.stderr);
  assert.equal(success.stdout, 'Offline ✓');
  for (const failure of [run('missing'), run('vector', 'wrong')]) {
    assert.equal(failure.status, 1);
    assert.equal(failure.stdout, '');
  }
});
