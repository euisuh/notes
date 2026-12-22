const { expect, test } = require('@playwright/test');
const { readFile } = require('node:fs/promises');

const url = process.env.NOTES_TEST_URL || 'http://127.0.0.1:8088';
const user = process.env.CRED_ID || 'ci@example.com';
const password = process.env.CRED_PW || 'ci-pass:word';
const body = (page) => page.getByRole('textbox', { name: 'Note body' });
const title = (page) => page.getByRole('textbox', { name: 'Note title' });
const blob = (page) => page.evaluate(() => localStorage.getItem('ej_notes_enc'));
const saved = (page) => expect(page.locator('.save-state')).toHaveText('saved');
const note = (id, text) => ({ id, title: id, body: text, pinned: false });
let cookies;
let salt;
let key;

function holdVault(page) {
  return page.evaluate(() => new Promise((ready) => {
    void navigator.locks.request('ej_notes_enc', () => new Promise((release) => {
      window.releaseVault = release;
      ready();
    }));
  }));
}

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await page.goto(url + '/credential?service=notes');
  await page.getByLabel('Username or Email').fill(user);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Unlock Notes' }).click();
  await expect(page.getByRole('button', { name: '+ new note' })).toBeVisible();
  cookies = await page.context().cookies();
  [salt, key] = await page.evaluate(() => [localStorage.ej_notes_salt, sessionStorage.ej_notes_key]);
  expect(atob(salt)).toHaveLength(16);
  expect(atob(key)).toHaveLength(32);
  await page.context().close();
});

test.beforeEach(async ({ context }) => {
  await context.addCookies(cookies);
  await context.addInitScript(({ salt, key }) => {
    if (!localStorage.getItem('ej_notes_salt')) localStorage.setItem('ej_notes_salt', salt);
    if (!sessionStorage.getItem('ej_notes_key')) sessionStorage.setItem('ej_notes_key', key);
  }, { salt, key });
});

async function create(page, name, text) {
  await page.getByRole('button', { name: '+ new note' }).click();
  await title(page).fill(name);
  await body(page).fill(text);
  await saved(page);
}

test('encrypts, reloads, previews escaped Markdown, then logs out', async ({ page }) => {
  const text = '# A heading\n\n**private text**\n\n<img src=x onerror=alert(1)>';
  await page.goto('/notes');
  await create(page, 'First', text);
  const encrypted = await blob(page);
  expect(JSON.parse(encrypted)).toMatchObject({ v: 1, iv: expect.any(String), ct: expect.any(String) });
  expect(encrypted).not.toContain('private text');
  await page.reload();
  await expect(body(page)).toHaveValue(text);
  await page.getByRole('button', { name: 'preview' }).click();
  await expect(page.getByRole('heading', { name: 'A heading' })).toBeVisible();
  await expect(page.locator('.markdown-preview img')).toHaveCount(0);
  await page.getByRole('button', { name: 'lock', exact: true }).click();
  await expect(page).toHaveURL(/\/credential\?service=notes$/);
  expect((await page.request.get('/notes/api/session')).status()).toBe(401);
});

test('wrong key preserves ciphertext and previous password recovers it', async ({ page }) => {
  await page.goto('/notes');
  await create(page, 'Private', 'intact');
  const encrypted = await blob(page);
  await page.evaluate(() => { sessionStorage.ej_notes_key = btoa('x'.repeat(32)); });
  await page.reload();
  await expect(page.getByText('could not be decrypted', { exact: false })).toBeVisible();
  expect(await blob(page)).toBe(encrypted);
  await page.getByLabel('Current username').fill(user);
  await page.getByLabel('Current password').fill('wrong-' + password);
  page.once('dialog', (dialog) => dialog.accept(password));
  await page.getByRole('button', { name: 'use previous password' }).click();
  await expect(page.getByRole('alert')).toContainText('Stored notes were left untouched.');
  expect(await blob(page)).toBe(encrypted);
  await page.getByLabel('Current username').fill(user);
  await page.getByLabel('Current password').fill(password);
  page.once('dialog', (dialog) => dialog.accept(password));
  await page.getByRole('button', { name: 'use previous password' }).click();
  await expect(body(page)).toHaveValue('intact');
  expect(await blob(page)).not.toBe(encrypted);
  await page.evaluate((validKey) => { sessionStorage.ej_notes_key = validKey; }, key);
  await page.reload();
  await expect(body(page)).toHaveValue('intact');
  await page.evaluate(() => { localStorage.ej_notes_enc = '{"v":1,"iv":"bad","ct":"bad"}'; });
  const corrupt = await blob(page);
  await page.reload();
  await expect(page.getByText('could not be decrypted')).toBeVisible();
  expect(await blob(page)).toBe(corrupt);
});

test('Back after lock does not restore the submitted password', async ({ browser }) => {
  const page = await browser.newPage();
  try {
    await page.goto(url + '/robots.txt');
    await page.goto(url + '/credential?service=notes');
    await page.getByLabel('Username or Email').fill(user);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Unlock Notes' }).click();
    await page.getByRole('button', { name: 'lock', exact: true }).click();
    await expect(page).toHaveURL(/\/credential\?service=notes$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/robots\.txt$/);
    await page.goForward();
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
  } finally {
    await page.close();
  }
});

test('public demo previews edits without creating a vault or session', async ({ browser }) => {
  const page = await browser.newPage();
  try {
    await page.goto(url + '/demo/');
    await page.getByLabel('Markdown', { exact: true }).fill('# Demo edit\n\n**Visible text**');
    const preview = page.getByRole('region', { name: 'Markdown preview' });
    await expect(preview.getByRole('heading', { name: 'Demo edit' })).toBeVisible();
    await expect(preview.locator('strong')).toHaveText('Visible text');
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
    expect(await page.context().cookies()).toEqual([]);
    await page.reload();
    await expect(preview.getByRole('heading', { name: 'Weekend plans' })).toBeVisible();
  } finally {
    await page.close();
  }
});

test('validates the whole migration and retains plaintext if writing fails', async ({ page }) => {
  await page.goto('/notes');
  const records = [note('Legacy', 'legacy plaintext')];
  const malformed = JSON.stringify([...records, { id: 'bad' }]);
  await page.evaluate((value) => { localStorage.ej_notes = value; }, malformed);
  await page.reload();
  await expect(page.getByText('migration paused')).toBeVisible();
  expect(await blob(page)).toBeNull();
  expect(await page.evaluate(() => localStorage.ej_notes)).toBe(malformed);

  const valid = JSON.stringify(records);
  await page.evaluate((value) => { localStorage.ej_notes = value; }, valid);
  await page.route('/notes-app.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: `const realSet = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
          if (key === 'ej_notes_enc') throw new DOMException('Disk full', 'QuotaExceededError');
          realSet.call(this, key, value);
        };\n${await response.text()}`,
    });
  });
  await page.reload();
  await expect(page.getByText('migration paused')).toBeVisible();
  expect(await page.evaluate(() => localStorage.ej_notes)).toBe(valid);
  expect(await blob(page)).toBeNull();

  await page.unroute('/notes-app.js');
  await page.reload();
  await expect(body(page)).toHaveValue('legacy plaintext');
  expect(await blob(page)).toBeTruthy();
  expect(await page.evaluate(() => localStorage.getItem('ej_notes'))).toBeNull();
});

test('concurrent tabs keep new notes and preserve both conflicting edits', async ({ page, context }) => {
  await page.goto('/notes');
  await create(page, 'Original', 'first body');
  const other = await context.newPage();
  await other.goto('/notes');
  await expect(body(other)).toHaveValue('first body');
  await create(page, 'Added in first tab', 'another note');
  await expect(other.getByRole('button', { name: /Added in first tab/ })).toBeVisible();
  await page.getByRole('button', { name: /Original/ }).click();
  await expect(body(page)).toHaveValue('first body');
  // Hold the vault lock until both tabs have an edit based on the same revision.
  await holdVault(page);
  await body(page).fill('first revision');
  await body(other).fill('second revision');
  await page.evaluate(() => window.releaseVault());
  await expect(page.getByRole('button', { name: /Original \(conflict copy\)/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: /Added in first tab/ })).toBeVisible();
  const revisions = [];
  for (const name of ['Original', 'Original (conflict copy)']) {
    await page.locator('.note-row').filter({
      has: page.getByText(name, { exact: true }),
    }).click();
    await expect(title(page)).toHaveValue(name);
    await expect(body(page)).toHaveValue(/revision/);
    revisions.push(await body(page).inputValue());
  }
  expect(revisions.sort()).toEqual(['first revision', 'second revision']);
});

test('a stale confirmation cannot delete a changed note', async ({ page, context }) => {
  await page.goto('/notes');
  await create(page, 'Keep this note', 'before');
  const other = await context.newPage();
  await other.goto('/notes');
  await expect(body(other)).toHaveValue('before');

  await page.getByRole('button', { name: 'delete', exact: true }).click();
  await holdVault(page);
  await body(other).fill('changed in the other tab');
  await expect.poll(() => page.evaluate(async () => {
    const { pending } = await navigator.locks.query();
    return pending.filter(({ name }) => name === 'ej_notes_enc').length;
  })).toBe(1);
  await page.getByRole('button', { name: 'confirm delete' }).click();
  await page.evaluate(() => window.releaseVault());

  await expect(page.getByRole('status')).toContainText('Review it before deleting');
  await expect(body(page)).toHaveValue('changed in the other tab');
  await expect(page.getByRole('button', { name: 'delete', exact: true })).toBeVisible();
});

test('switching flushes the newest draft and a failed write can be retried', async ({ page }) => {
  await page.clock.install();
  await page.goto('/notes');
  await create(page, 'First', 'original');
  await create(page, 'Second', 'second');
  await page.clock.fastForward(650);
  await body(page).fill('latest');
  await page.clock.fastForward(700);
  await page.getByRole('button', { name: /First/ }).click();
  await expect(title(page)).toHaveValue('First');
  await page.getByRole('button', { name: /Second/ }).click();
  await expect(body(page)).toHaveValue('latest');
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === 'ej_notes_enc') {
        Storage.prototype.setItem = set;
        throw new DOMException('Disk full', 'QuotaExceededError');
      }
      return set.call(this, name, value);
    };
  });
  const before = await blob(page);
  await body(page).fill('retry me');
  await expect(page.locator('.save-state')).toHaveText('save failed');
  expect(await blob(page)).toBe(before);
  await page.getByRole('button', { name: 'retry save' }).click();
  await saved(page);
  await page.reload();
  await expect(body(page)).toHaveValue('retry me');
});

test('exports and restores a portable encrypted backup', async ({ page }) => {
  await page.goto('/notes');
  await create(page, 'Backup note', 'portable content');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'export encrypted backup' }).click();
  const file = await (await download).path();
  const data = await readFile(file, 'utf8');
  expect(data).not.toContain('portable content');
  expect(JSON.parse(data)).toMatchObject({ format: 'notes-vault', version: 1, salt });
  await page.evaluate(() => localStorage.removeItem('ej_notes_enc'));
  await page.reload();
  await expect(page.getByText('No notes yet.').first()).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept(password));
  await page.locator('input[type=file]').setInputFiles({ name: 'vault.json', mimeType: 'application/json', buffer: Buffer.from(data) });
  await expect(body(page)).toHaveValue('portable content');
});

test('lock conceals notes immediately even when logout stalls', async ({ page }) => {
  await page.route('/notes/api/logout', () => {});
  await page.goto('/notes');
  await create(page, 'Secret', 'secret body');
  await page.getByRole('button', { name: 'lock', exact: true }).click();
  await expect(body(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/credential\?service=notes$/, { timeout: 5000 });
});

test('deletion flushes its own pending draft without refusing the confirmation', async ({ page }) => {
  await page.clock.install();
  await page.goto('/notes');
  await create(page, 'Delete me', 'before');
  await page.clock.pauseAt(new Date(Date.now() + 2000));
  await body(page).fill('unsaved change');
  await page.getByRole('button', { name: 'delete', exact: true }).click();
  await page.getByRole('button', { name: 'confirm delete' }).click();
  await expect(page.getByText('No notes yet.').first()).toBeVisible();
});

test('lock persists an encrypted recovery copy when a vault write stalls', async ({ page, context }) => {
  await page.goto('/notes');
  await create(page, 'Stalled note', 'saved body');
  const other = await context.newPage();
  await other.goto('/notes');
  await expect(body(other)).toHaveValue('saved body');
  await holdVault(other);
  await body(page).fill('unsaved recovery text');
  await page.getByRole('button', { name: 'lock', exact: true }).click();
  await expect(body(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/credential\?service=notes$/);
  const drafts = await page.evaluate(() => Object.entries(localStorage)
    .filter(([name]) => name.startsWith('ej_notes_recovery_')).map(([, value]) => value));
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).not.toContain('unsaved recovery text');
  await other.evaluate(() => window.releaseVault());
  await context.addCookies(cookies);
  await page.goto('/notes');
  await expect(body(page)).toHaveValue('unsaved recovery text');
  await expect(page.getByRole('button', { name: /Stalled note \(recovered draft\)/ })).toBeVisible();
});

test('requests persistent storage once and tracks the age of a backup', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.storage.persist = async () => {
      localStorage.persistCalls = Number(localStorage.persistCalls || 0) + 1;
      return false;
    };
  });
  await page.goto('/notes');
  await expect(page.getByText(/Persistent storage is unavailable/)).toBeVisible();
  await create(page, 'Backup reminder', 'text');
  await expect(page.getByText('No backup exported yet.')).toBeVisible();
  await page.evaluate(() => { localStorage.ej_notes_last_backup = new Date(Date.now() - 8 * 86400000).toISOString(); });
  await page.reload();
  await expect(page.getByText('No backup exported in 8 days.')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'export encrypted backup' }).click();
  await download;
  await expect(page.getByText(/No backup exported/)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.persistCalls)).toBe('1');
});

test('imports plaintext and rejects malformed or oversized backups without writing', async ({ page }) => {
  await page.goto('/notes');
  const upload = (data) => page.locator('input[type=file]').setInputFiles({
    name: 'notes.json', mimeType: 'application/json', buffer: Buffer.from(data),
  });
  const original = { ...note('Imported', 'first body'), updatedAt: '2026-01-01T00:00:00Z' };
  await upload(JSON.stringify([original]));
  await expect(body(page)).toHaveValue('first body');
  await upload(JSON.stringify([{ ...original, updatedAt: '2026-01-01T01:00:00+01:00', body: 'copy' }]));
  await expect(page.getByRole('status')).toContainText('0 added, 0 overwritten, 1 copied');
  await expect(page.getByRole('button', { name: /Imported \(import copy\)/ })).toBeVisible();
  const before = await blob(page);
  await upload(JSON.stringify([original, original]));
  await expect(page.getByRole('status')).toContainText('Invalid or duplicate note');
  await upload(' '.repeat(8 * 1024 * 1024 + 1));
  await expect(page.getByRole('status')).toContainText('8 MiB file limit');
  expect(await blob(page)).toBe(before);
});
