# Conventions for the Gherkin suite

Read this before running any `.feature` file. Every term below is used verbatim in the scenarios; when a step says something in quotes, match that exact visible text (or accessible name) — the strings in this file were checked against the source.

## 1. Environment (never touch the live vault)

```bash
rm -rf /tmp/e2ee-test-vault && mkdir -p /tmp/e2ee-test-vault
env ORGANIZER_DIR=/tmp/e2ee-test-vault NEXTAUTH_URL=http://localhost:3097 \
    NEXTAUTH_SECRET=test-secret-test-secret-test-secret bun run dev --port 3097
```

- Always pass `ORGANIZER_DIR` on the command line: a globally exported one (from `bun run setup`) beats `.env.local` and would point the test server at the real vault.
- `<vault>` = the signed-in user's data dir under `ORGANIZER_DIR` (see `getUserDataDir(email)`); "on disk" paths in scenarios are relative to it unless they start with `ORGANIZER_DIR/` (organizer-root files: `.users.json`, `.auth.json`, `.api-keys.json`).
- Each feature file starts with a comment header listing the source files it covers — read those when a step is ambiguous; the code is the source of truth, not `feature/e2ee-vault/*.md`.

## 2. Accounts

| Term | How to get it |
|---|---|
| **approve** `<email>` | set that user's `approval` to `"approved"` in `ORGANIZER_DIR/.users.json` (no restart needed) |
| **the password account** / `@login-password` | register at `/register` (fields located by `name`, labels aren't bound to inputs), approve, sign in. Encrypted from birth: `.vault.json` has `kekSource: "login-password"`, `enrollment.state: "done"` |
| **separate-password test account** | register + approve + sign in, then **delete `<vault>/.vault.json` while still signed in, never sign out**, reload `/editor` → "Create your vault". Stands in for a Google account without needing OAuth |
| **plain account** / `@plain-only` | an account with no `.vault.json` (Google sign-in, or the separate-password recipe stopped before creating the vault / skipped with "Not now — keep using notes without encryption"). Needed for anything that uses server search, since `GET /api/search` returns `409 vault-encrypted` once a vault exists |
| **Vault Password** | `correct horse battery staple` unless a scenario says otherwise (min 12 chars) |
| **the recovery key** | shown once on "Save your recovery key"; base32, matches `/^[A-Z2-7]{4}(-[A-Z2-7]{4})+$/`; input is case- and hyphen-insensitive. Capture it from the DOM into a variable |
| **a well-formed wrong recovery key** | a valid-format key from a *different* vault (decodes to 32 bytes, fails to unwrap) — distinct from a malformed one |
| **a unique client IP** | send `X-Forwarded-For: 10.x.y.z` (fresh per scenario) so rate-limit buckets don't bleed between scenarios |
| **browser A / browser B**, `@two-clients` | two independent browser contexts (separate IndexedDB) signed in as the same user |

## 3. Vocabulary

| Term | Meaning |
|---|---|
| fresh vault dir | stop server, `rm -rf` `ORGANIZER_DIR`, recreate, restart |
| fully-enrolled | `<vault>/.vault.json` exists with `enrollment.state = "done"` |
| an envelope | file whose line 1 is `---` and line 2 is `tnk: <n>` (`isEnvelope()`) |
| written on disk | read the file under `<vault>` directly, bypassing the app |
| I create note "<p>" with body "<t>" | create in the app, type the body, `Ctrl+S`, rename via the native `prompt("New name:")` if needed |
| lock the vault | **reload the page.** There is no Lock button and the auto-lock timer is never armed (`@pending` scenarios). A reload stays unlocked only if "Remember this device — skip the password next time" was ticked (silent device unlock) |
| force a sync | `window.dispatchEvent(new Event('online'))` — the sync loop also runs on mount and every 30 s |
| route aborts / responds 500 | `page.route()` interception to simulate the server being unreachable or failing; don't actually stop the server mid-scenario |
| IndexedDB | database `tinker-note-docs`; stores `notes`, `documents`, `mutations`, `meta`, `vault`. With a vault unlocked, `notes`/`documents` hold envelopes only |
| media on disk | `<vault>/.media/<uuid><ext>` + registry `<vault>/.media.json` (encrypted entries carry `encryption: { wrappedKey, noncePrefix, chunkSize, plaintextSize, gen }`) |
| the auth helper | a small bun script that calls `lib/crypto/keyring.ts` functions directly (derive `authProof`, build a recover proof) for `@api` scenarios that need client-side crypto without a browser |
| CLI | `TINKER_TOKEN=<tnk_…> bun run cli <cmd>` (or the built `tinkernote`). Exit codes: 0 ok, 1 failure, 2 usage error. Add `--json` for machine output |

## 4. Tags

- `@smoke` — run on every change (one or a few per feature, fast)
- `@ui` — driven in a browser by `playwright-cli`
- `@api` — HTTP only; use playwright's request context (or `curl`). Always assert method, status **and** the `error` code when one is given
- `@cli` — shells out to the CLI
- `@two-clients` — needs two browser contexts
- `@login-password` — email/password account flows
- `@plain-only` — must run on a plain (non-encrypted) account
- `@no-server-key` / `@key-rotation` — (file 07) server started without `SERVER_VAULT_KEY` / restarted with a new seed; see that file's header for how
- `@manual` — needs a human, OS feature, or fault injection the runner can't do
- `@pending` — feature the app does not have (or a confirmed app bug); each has a one-line comment saying why. **Run it only to check whether it has started passing; never count a failure as a regression**

Files 07, 08 and 13 define a few extra terms in their own headers (admin account, forged session cookie, fake microphone, mobile viewport, scratch CLI config). Stagehand harness tooling (`stagehand/PLAN.md`) implements these recipes.

## 5. Locating elements

- Prefer accessible role + name (`getByRole('button', { name: "Create vault" })`), then visible text, then `title`/`aria-label`.
- Tree rows: `[data-tree-node][data-path="<path>"]` — **take the last match**, Pinned and Recent sections render copies of the same row.
- Useful labels: "More actions", "Note actions", "Click to rename", "Refresh file tree", "Folder view", "Sort files" (the SortBadge in Manual mode is an icon with that title — there is no "Order" text), "Show password" / "Hide password", "Save (Ctrl+S)" (an unsaved note shows a dot on it and "●" on its tree row; there is no tab strip).
- Encrypted media elements: `src` is a `blob:` URL; the canonical `/api/media?path=…` is in `data-media-src`.

## 6. Verified UI strings (by area)

- **Vault creation/unlock:** "Create your vault", "Create vault", "Vault Password", "Confirm", "At least 12 characters.", "Passwords don't match.", "Not now — keep using notes without encryption", "Save your recovery key", "Copy" / "Copied", "I've saved this recovery key somewhere safe.", "Continue", "Checking vault…", "Unlock your vault", "Unlock", "Unlocking…", "Incorrect password", "Use recovery key instead", "Use Vault Password instead", "New Vault Password", "Confirm new password", "Reset & unlock", "Vault Password reset", "Incorrect recovery key", "Couldn't reach your vault", "Retry", "Remember this device — skip the password next time".
- **Login/register/recovery:** "Create account", "Account already exists for this email.", "That folder name is already taken.", "Incorrect email or password.", "Forgot password?", "Reset password and sign in", "Back to sign in", "Email or recovery key is incorrect.", "Recovery failed. Please try again.", "Too many requests", "Incorrect current password".
- **Devices/rotation:** "Add a device", "Add device", "Invalid pairing code", "No trusted devices yet.", "this device", "I've added it — check again", "Rotate Vault Key", "Rotate".
- **Enrollment/disable:** "Action needed →", "Encrypt existing notes…", "Encrypt N notes", "Encrypt now", "I have a backup of my notes.", "Download notes backup (.zip)", "Disable encryption…", "Confirm your Vault Password", "Incorrect Vault Password", "Decrypt and disable", "Disable encryption — unfinished", "Keep encryption", "Finish disabling", "Encryption is off.".
- **Notes/sidebar:** context menu "Cut", "Copy", "Paste", "Rename", "New note here", "Move…"; note ⋯ menu "Close", "Copy", "Publish", "Share link", "Unshare"; Settings "Manage API Keys", "Generate key".
- Toasts auto-dismiss after ~4 s; the sort-lock toast appears **bottom-left**, others bottom-right.

## 7. Runner notes

- **Reload re-locks the vault** (unless the device is trusted). The active tab **is** restored after unlock — `src/routes/EditorRoute.tsx` keeps `activeTabPath` in localStorage.
- **The URL is always `/editor`.** No per-note URLs; `/editor/<path>` is a 404.
- **Drag and drop needs real pointer movement**: mousemove, mousedown, several mousemove steps > 5 px, mouseup. `playwright-cli drag` can update the sidebar without the server receiving the move. Touch: drag starts after a 600 ms hold; the context menu opens on a 500 ms long-press (use "Move…" for touch moves).
- **Native dialogs**: context-menu Rename is `prompt()` (accept with `dialog-accept <text>`, name without `.md`); Publish/Share show `confirm()` warning the copy is "NOT end-to-end encrypted".
- **Settings** opens from the gear button; the drawer can be off-screen at 1280 px — scroll it into view. Sign out may need a DOM-level click.
- localStorage keys you may need to reset: `viewMode`, `theme`, `fontSize`, `tree-sort-mode`, `folder-expanded:<path>`, `explorerExpanded`, `recent-collapsed`, `activeTabPath`, `vaultEncryptionSkipped`.
- **Never run `playwright-cli close-all`** on a shared machine; close only your own session with `-s=<name>`.
- Don't assert on timings tighter than the app's own: autosave is a 30 s debounce plus a 60 s interval (active tab only); use `Ctrl+S` when a scenario just needs the note saved.
