# Architecture

## Overview

```
Browser
  └─ /credential?service=notes   ← auth gate
       POST /notes/api/auth
            │
       notes-backend (Flask)
       reads NOTES_CREDENTIAL, signs cookie with NOTES_SESSION_SECRET and a credential-bound salt
            │
         200 OK + notes_session cookie (HttpOnly)
            │
       /notes                         ← nginx auth_request → /notes/api/session
       localStorage['ej_notes_enc']   ← AES-GCM ciphertext (never leaves browser)
```

## Request routing

```
nginx (port 80)
  ├─ /notes, /notes/*, /notes-app.js  → auth_request; 401 → 302 /credential?service=notes
  ├─ /credential                       → public/credential/index.html (public)
  ├─ /notes/api/auth                   → notes-backend:8080, rate-limited 5r/m
  └─ /notes/api/*                      → notes-backend:8080 (Flask)
```

## Auth flow

1. User visits `/credential?service=notes`
2. `credential-app.jsx` renders the login form
3. On submit: `POST /notes/api/auth` with `{id, password}`
4. Flask compares against `NOTES_CREDENTIAL` (fallback `KEYRING_CREDENTIAL`) in constant time; on success sets `notes_session`, a signed, HttpOnly, Secure, SameSite=Strict cookie valid for 12 h and bound to the current credential
5. The browser derives the AES-GCM key from the password (PBKDF2-SHA256, 600k iterations, salt in `localStorage['ej_notes_salt']`) and stores the raw key in `sessionStorage['ej_notes_key']`, then goes to `/notes`
6. nginx calls `/notes/api/session` via `auth_request` for `/notes`, `/notes/*` and `/notes-app.js`; 204 serves the file, 401 redirects to the login page
7. `notes-app.jsx` imports the key; if the tab has no key it sends the user back to the login page to re-enter the passphrase

## Notes storage

`localStorage['ej_notes_enc']` holds `{v, iv, ct}`, the AES-GCM encryption of the notes JSON array. Legacy plaintext `ej_notes` is migrated on first load and removed after schema validation and a complete content comparison on round-trip. Recovery requires the previous password to decrypt the vault and fresh server authentication to derive its replacement key.

## Save behaviour

- Changes debounce for 800 ms. Each write reads the latest encrypted collection and applies a single note change under a same-origin Web Lock.
- Storage events refresh other tabs. An edit against a changed or deleted revision becomes a conflict copy. A stale deletion requires review.
- Changing selection flushes pending edits. Failed writes keep the draft available for retry. `visibilitychange` and `pagehide` start a best-effort flush.
- Lock hides the editor while attempting a flush. If the flush fails or stalls, the tab writes the pending note as separate ciphertext. The next unlock restores it as a copy.
- Encrypted exports package the current salt and ciphertext. Import decrypts with the original password, merges by ID and timestamp, and preserves differing older or equal revisions as copies.

## Frontend build

`npm run build` uses esbuild to bundle JSX with production React. nginx serves scripts and the bundled Latin fonts from the app's origin.

## Container layout

```
docker-compose.yml
  notes-nginx (nginx:alpine)
    COPY built dist/ → /usr/share/nginx/html/
    port 127.0.0.1:8088:80
    depends_on: healthy notes-backend

  notes-backend (python:3.12-slim + flask + gunicorn)
    backend/app.py
    NOTES_CREDENTIAL, NOTES_SESSION_SECRET from .env
    port :8080 (internal only)
    one threaded Gunicorn worker shares an in-memory login failure counter
```
