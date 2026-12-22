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
  page.once('dialog', (dialog) => dialog.accept(password));
  await page.getByRole('button', { name: 'use previous password' }).click();
  await expect(body(page)).toHaveValue('intact');
  expect(await blob(page)).not.toBe(encrypted);
  await page.reload();
  await expect(body(page)).toHaveValue('intact');
  await page.evaluate(() => { localStorage.ej_notes_enc = '{"v":1,"iv":"bad","ct":"bad"}'; });
  const corrupt = await blob(page);
  await page.reload();
  await expect(page.getByText('could not be decrypted')).toBeVisible();
  expect(await blob(page)).toBe(corrupt);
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
