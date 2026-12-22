# notes

A local-first markdown scratchpad. Notes are encrypted in the browser and stored in `localStorage`. The server only checks the login; it never sees note content. No sync, single account.

**Live:** [uiseoya.com/credential?service=notes](https://uiseoya.com/credential?service=notes)

The public Markdown demo lets visitors edit a sample and see the real renderer without signing in. Open `/demo/` on a current build. To publish it on GitHub Pages, set Pages to **GitHub Actions** and run the **demo** workflow. The workflow publishes only the sample editor.

---

## Screenshots

| Auth gate | Notes app |
|-----------|-----------|
| ![Credential gate](docs/screenshots/credential.png) | ![Notes app](docs/screenshots/notes.png) |

---

## Features

- Create, edit, delete, and pin notes
- Full-text search across title and body
- Autosave after 800 ms and cross-tab updates with conflict copies
- Markdown preview for headings, lists, quotes, emphasis, and code
- Portable encrypted backup and restore, plus plaintext JSON import and export
- Word count and relative timestamps
- Pinned notes sort to top
- Dark / light theme toggle

---

## Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Static HTML + production React 18 bundled with esbuild |
| Styles | CSS custom properties, dark/light themes |
| Auth backend | Flask 3 + Gunicorn (`/notes/api/auth`, `/notes/api/session`, `/notes/api/logout`) |
| Server | nginx:alpine |
| Container | Docker + Docker Compose |

---

## How it works

```
Browser
  └─ /credential?service=notes      ← login form (public)
       POST /notes/api/auth          ← nginx (rate-limited) → Flask
       200 + Set-Cookie: notes_session (signed, HttpOnly, Secure, SameSite=Strict, 12 h)
       browser derives AES key from the password (PBKDF2) → sessionStorage
       └─ /notes                     ← nginx auth_request → Flask /notes/api/session
            localStorage['ej_notes_enc']  ← AES-GCM ciphertext of all notes
```

Access control is enforced by nginx. `/notes`, everything under `/notes/` (including `/notes/index.html`), and `/notes-app.js` are served only when the backend accepts the `notes_session` cookie. Without it nginx answers `302 → /credential?service=notes`. The client does not decide access.

Sessions expire after 12 hours. Changing `NOTES_CREDENTIAL` or `NOTES_SESSION_SECRET` and recreating the backend invalidates existing cookies. Lock hides the editor immediately and clears the session after saving or preserving an encrypted recovery draft. If both writes fail, the editor reopens with the draft available for retry.

---

## Deploy

### Prerequisites

- Docker + Docker Compose

### Prebuilt images

Copy `docker-compose.yml` into a directory and create a `.env` from the settings below.

```bash
docker compose up -d --no-build
```

The [v1.0.0 release](https://github.com/euisuh/notes/releases/tag/v1.0.0) provides public [notes](https://github.com/euisuh/notes/pkgs/container/notes) and [notes-auth](https://github.com/euisuh/notes/pkgs/container/notes-auth) images for Linux amd64 and arm64. Set `NOTES_VERSION=v1.0.0` in `.env` to pin both images. Each tagged release runs CI before publishing.

### Build from source

```bash
git clone https://github.com/euisuh/notes.git
cd notes
# Create .env with NOTES_CREDENTIAL and NOTES_SESSION_SECRET from the table below.
docker compose up -d --build
```

Runs on `127.0.0.1:8088` by default. Use HTTPS through a reverse proxy for production. The browser needs a secure context and Web Locks support to edit notes.

Close notes tabs from the previous release before editing after an upgrade.

For custom branding in a source build, edit `data-brand` and `data-tz` on the root element in both page templates. The defaults are `notes` and the browser's local timezone. For a fixed timezone, use an IANA name such as `Asia/Seoul`.

When using a reverse proxy, set `NOTES_TRUSTED_PROXY` to the exact proxy peer IP as seen by the notes nginx container, which may be the Docker bridge gateway. Restrict the listener to that proxy and have the edge proxy overwrite the incoming header with the actual client address. For a single nginx edge, use `proxy_set_header X-Forwarded-For $remote_addr;`. Recreate nginx after changing the setting. With the default value, TCP forwarding headers are ignored and proxied clients share the apparent peer's rate limit.

### Environment variables

| Variable | Description | Default |
|----------|-------------|---------|
| `NOTES_CREDENTIAL` | Login credential (`identifier:password`). The password is also the encryption passphrase. | none (login refused) |
| `NOTES_SESSION_SECRET` | Key that signs the session cookie, ≥ 32 chars. Rotating it signs everyone out. | none (login refused) |
| `NOTES_COOKIE_SECURE` | `0` drops the `Secure` cookie flag, for plain-HTTP testing on a non-localhost host only | `1` |
| `NOTES_TRUSTED_PROXY` | Trusted proxy IP or narrowly scoped CIDR for `X-Forwarded-For`. | `unix:` |
| `KEYRING_CREDENTIAL` | Deprecated fallback, read only when `NOTES_CREDENTIAL` is unset. Kept so existing `.env` files keep working. | — |

### Health check

```bash
curl http://localhost:8088/notes/api/health
# {"status": "ok"}
```

### Tests

```bash
python -m pip install --require-hashes -r backend/requirements.txt
(cd backend && python -m unittest -v)
npm ci
npm run build
npm run test:unit
npx playwright install chromium
# Against a running stack, with CRED_ID and CRED_PW set to its test login:
npm test
tests/gate_test.sh
```

CI runs the frontend build, frontend and backend unit tests, Python dependency audit, nginx config check, Chromium tests, and HTTP gate tests. Run the gate test last because it exhausts the login rate limit.

### Local dev

The app needs nginx and the backend; a plain static server no longer works because the notes page is gated. Use `docker compose up --build` and open `http://localhost:8088/credential?service=notes`.

---

## Storage

| Key | Where | Content |
|-----|-------|---------|
| `ej_notes_enc` | localStorage | `{"v":1,"iv":"<b64>","ct":"<b64>"}`: AES-GCM-256 encryption of the notes JSON array |
| `ej_notes_salt` | localStorage | Random 16-byte PBKDF2 salt (per browser) |
| `ej_notes_key` | sessionStorage | Raw AES key for the current tab, set at login, removed by `lock` |

The key is PBKDF2-SHA256 over the login password, 600,000 iterations, with the salt above. The decrypted array has the shape:

```json
[{ "id": "uuid", "title": "string", "body": "string", "pinned": false,
   "createdAt": "ISO 8601", "updatedAt": "ISO 8601" }]
```

On first load after upgrading, plaintext notes in `localStorage['ej_notes']` are encrypted into `ej_notes_enc`; the plaintext key is removed only after the entire validated array round-trips with identical content. If validation or storage fails, the editor stays locked and the original stays available.

### Backups and password changes

- Choose **export encrypted backup** for a portable versioned vault. It includes the salt and ciphertext. Import prompts for the password used at export and encrypts the merged notes under this browser's current key.
- Choose **export plaintext JSON** when you need readable data. Treat that file as private. Both formats import by note ID. Newer notes overwrite existing revisions. Older or equally dated notes with differing content become import copies. The import notice lists the number added, overwritten, and copied. Vault writes must fit within 10,000 notes, 1,048,576 UTF-16 code units per string, and an 8 MiB encrypted backup. The browser's storage quota can be lower.
- Before rotating the login password, export an encrypted backup. After rotation, sign in with the new password, re-enter your current credentials on the recovery screen, and enter the old password to re-encrypt the vault. On a fresh profile, import the backup.
- The offline recovery CLI can decrypt the full JSON backup or write one note's original Markdown by ID. See the [v1 vault format and recovery commands](docs/vault-format.md).

---

## Structure

```
public/
  notes/
    index.html          # Notes app shell and styles
  credential/
    index.html          # Auth gate shell
  notes-app.jsx         # Compiled to the gated notes-app.js
  credential-app.jsx    # Auth gate (notes service only)
  favicon.ico / favicon.png / robots.txt
backend/
  app.py                # Flask auth: login, session check, logout
  test_app.py           # Backend unit tests
  requirements.txt
  Dockerfile
nginx.conf              # Routes and gate: /notes (auth_request), /credential, /notes/api/
tests/                  # HTTP gate and Chromium persistence tests
Dockerfile              # nginx image
docker-compose.yml
```

---

## Security notes

- The notes page and script are gated server-side by nginx `auth_request`. Opening `/notes/index.html` directly without a valid session redirects to the login page.
- Login attempts are limited to 5 per minute per client IP (burst 5) by nginx; extra attempts get `429`. Behind a configured trusted proxy, nginx uses the forwarded client IP. Flask also limits repeated failures per client and identifier bucket.
- The credential is compared in constant time. It is read from the environment only.
- Notes are encrypted at rest in `localStorage` with a key derived from the login password.
- nginx sends security headers on pages and assets. CSP allows only same-origin scripts. Gated responses also send `Cache-Control: private, no-store`.
- The credential gate is marked `noindex, nofollow`. `robots.txt` disallows all crawlers.

### Limitations

- The encryption protects data at rest in the browser profile. While a tab is unlocked, the raw key sits in that tab's `sessionStorage` (which browsers may write to disk for session restore), readable by any script running on the page; it is not protected against XSS or a compromised browser.
- Clearing site data deletes the local vault and its salt. Recovery requires a backup and, for encrypted backups, the original password. Notes do not sync across browser profiles or devices.
- Browsers can evict the vault and salt under storage pressure. Safari may also clear script-written storage after seven days of browser use without site interaction. Notes requests persistent storage on first unlock and warns if the request fails. Keep an exported backup outside the browser profile. [Browser storage and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
- Saves are encrypted asynchronously. An edit made in the last ~800 ms before the tab is closed is flushed on `visibilitychange`/`pagehide` on a best-effort basis and can be lost if the browser tears the page down first.
- If existing plaintext notes cannot be encrypted on first load (e.g. storage full), editing is disabled and the plaintext is kept until a reload succeeds.
- Corrupt-payload backups from before this change (`ej_notes_corrupt_*`) are plaintext and are not migrated.
- Sessions are stateless: logout clears the cookie in that browser, but a copied cookie stays valid until it expires (12 h) or the login credential or session secret changes.

---

## License

MIT, see [LICENSE](LICENSE).
