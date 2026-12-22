# notes-vault v1

An encrypted backup is a UTF-8 JSON object with these fields.

| Field | Value |
|---|---|
| `format` | `"notes-vault"` |
| `version` | `1` |
| `salt` | Standard Base64 of the original 16-byte vault salt |
| `blob.v` | `1` |
| `blob.iv` | Standard Base64 of a fresh 12-byte nonce |
| `blob.ct` | Standard Base64 of ciphertext followed by the 16-byte authentication tag |

Derive 32 bytes using PBKDF2-HMAC-SHA-256 with 600,000 iterations, the decoded salt, and the original password encoded as UTF-8. Decrypt the ciphertext with AES-256-GCM using the nonce and tag, with empty additional authenticated data. The plaintext is a UTF-8 JSON array of notes. Each note has a unique nonempty string `id`, string `title` and `body`, optional boolean `pinned`, and optional ISO timestamp strings `createdAt` and `updatedAt`.

The [v1 fixture](../tests/fixtures/vault-v1.json) uses the password `notes test fixture` and contains one note with the body `Offline ✓`. Its fixed salt and nonce are for interoperability tests.

## Recover a backup offline

Use Node.js 24 or newer. From the repository root, run the following in Bash. The CLI takes the original password on stdin and writes verified plaintext JSON to stdout.

```bash
read -r -s -p 'Backup password: ' backup_password
printf '\n'
(umask 077 && set -o noclobber && printf '%s\n' "$backup_password" | node scripts/decrypt-vault.mjs backup.json > recovered.json)
unset backup_password
```

A failed check exits nonzero and produces no plaintext. The shell may create an empty output file on failure. Keep recovered JSON private.

To recover just one note as Markdown, find its ID in the JSON output, then replace the `node` invocation above with `node scripts/decrypt-vault.mjs backup.json --markdown NOTE_ID` and redirect to a new `.md` file. This writes the selected note's original body. An unknown ID exits nonzero with empty stdout.
