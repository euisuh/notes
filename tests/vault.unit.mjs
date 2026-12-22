import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeNotes, openBackup, validateImport } from '../public/notes-crypto.js';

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
