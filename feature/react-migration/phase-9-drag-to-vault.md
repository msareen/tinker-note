# Phase 9 — Drag to vault & connected mode

**Goal:** a local file or folder becomes a vault note by dragging it onto the vault pane, and the desktop app signs in to a server without a password-in-renderer compromise.

## Part A — Connected mode (desktop auth)
1. Reuse the CLI browser login protocol (`connected-lib/src/cliAuth.ts`): the app generates Ed25519 + X25519 keys, opens the system browser on `<server>/cli-auth?...`, listens on a loopback port (or `tinker://` deep link, preferred because no port is opened; register the protocol), verifies the code, and stores the `tnk_…` credential via Electron `safeStorage` (OS keychain-backed). No private key crosses the network.
2. Requests are signed in the **main process** (bearer assertion, 120 s lifetime) and forwarded to the renderer via IPC fetch; the renderer never holds the Ed25519 key. `HttpBackend` takes a transport (`window.fetch` for web, `ipcFetch` for desktop).
3. **Encrypted vaults:** the CLI-login flow (`linkApiKeyToVault`) wraps the Vault Key to the *credential's* X25519 key. That key sits in the `tnk_…` token held by the main process, so it is not the renderer's device wrap. The renderer unlocks as in the browser: password, then a per-browser device wrap (`lib/crypto/device.ts`, IndexedDB under `app://`, which must persist across launches) for silent later launches. Server-managed vaults unlock via `POST /api/vault/unlock`. Lock/unlock UX is the existing `UnlockGate`. Decide here whether main may unwrap with the credential's `x` key and hand the Vault Key to the renderer to skip the first password prompt. Recommendation: no for v1, because the Vault Key would cross IPC and the device-wrap path already makes later launches silent.
4. Multiple servers/accounts: a small account switcher (one active at a time); logout revokes the key (`DELETE /api/keys`) as `tinkernote logout` does.
5. Compatibility: servers without `GET /api/cli-auth` produce the same "paste a key" fallback the CLI has.

## Part B — Drag to vault
1. UI (in `desktop/`, D9): with a vault connected, the sidebar shows **Local** and **Vault** panes (or a "Vault" drop target in a split view). Dragging a file/folder from the Local pane, the OS file manager, or a tab onto a vault folder **copies** it in; a modifier (Shift) **moves** (deletes local after a verified upload); "Save to vault…" in the note menu does the same for the open file.
2. Import pipeline (`lib/importToVault.ts`), shared with web drag-drop; it takes a source reader (browser `File` on web, a granted-path reader over IPC supplied by `desktop/`) so it never touches the filesystem itself: name collision policy (ask: replace / keep both with `-2` / skip; "apply to all"), folder import preserves structure, `.md` only plus HTML (Phase 10) and media; non-note files are listed as skipped.
3. **Frontmatter** gets `date`/`source` injection from the server's existing rule for plaintext; for an encrypted vault the client builds the envelope (`keyring.encryptNote`) before `POST` — the same boundary points as drag-drop import today (`useAppShellCore`).
4. **Relative images → media://.** Local notes reference images by relative path; on import each referenced local image is uploaded through the existing media pipeline (`useMediaUpload`, encrypted when the vault is) and the markdown rewritten to `![alt](media://uuid.ext)`. Missing files stay as is and are reported in the import summary. Reverse export (vault → local) does the opposite when the user chooses "Save a copy locally".
5. Progress, cancel, resume (idempotent per file), concurrency cap (3), size limits identical to the server's, a final summary toast with a link to the imported folder.
6. After a *move*, the local tab is converted to the vault note (same tab, new `NotesBackend`), keeping undo history where possible.
7. Audit: imported notes appear in "Recent changes" as the credential `api-key` (label "Desktop"); no content is logged.

## Acceptance
- Login by browser flow works against a throwaway server; token survives restart; logout revokes server-side.
- Drag one file, a folder tree, a collision, a note with 3 relative images, into (a) a plaintext vault, (b) an encrypted zero-knowledge vault (server holds only envelopes; verify on disk), (c) a server-managed vault. Verify with disk reads, not the UI.
- Interrupting an import and re-running finishes without duplicates.
- Gherkin `15-desktop-connected-and-import.feature` + suite on `desktop-connected`; import results asserted from disk. Cross-version: desktop app against a pre-1.0 server falls back gracefully.

## Rollback
Part B is UI-additive; Part A can be hidden to keep Local-only.

## Open questions
- Should "move" be allowed at all in v1 (data-loss risk)? Recommendation: copy-only in v1; "Move" appears only after a verify-by-readback step.
- Deep link vs loopback listener for the login callback (deep link needs protocol registration on Linux/portable builds).

## Status (react-migration branch)

**Part A — connected mode: built and verified** (`desktop/e2e/auth.mjs` 14 checks, `connected.mjs` 15, unit tests in `desktop/src/main/desktop.test.ts`)
- Browser sign-in runs in the **main process**: `desktop/src/main/auth.ts` reuses `cli/login.ts` (key generation, `/api/cli-auth` probe, loopback listener, verification code) and `connected-lib` (`encodeTinkerToken`). Private keys never leave the process or cross IPC. The token is stored with Electron `safeStorage` (`credentials.bin`); with no OS keychain it lives in memory only.
- Requests are signed in main (`bearer.ts`, 120 s EdDSA assertions); the proxy answers `/api/auth/session|guard|csrf|signout` itself for a credential session. Sign-out `DELETE /api/keys` first and removes nothing if the server is unreachable.
- Password sign-in inside the app remains (opt-in on the sign-in screen); session cookies are now persisted through the same encrypted store.
- Decision on the open question: the Vault Key is **not** handed over by main. An encrypted vault unlocks in the renderer (password, then the browser-style device wrap), as the plan recommended. The loopback listener was used instead of a `tinker://` deep link (no protocol registration needed).
- The approval page itself (`/cli-auth`) is the existing, already-tested one; `auth.mjs` stands in for it by calling the same `POST /api/keys` and loopback callback, not by driving a real browser.

**Part B — import: pipeline built and verified, UI partly**
- `lib/importToVault.ts` (shared, no I/O of its own): structure kept, notes only (`.md`/`.html`), relative images uploaded and rewritten to `media://` (not in code fences; missing/out-of-root reported), collision policy, resume without duplicates (a destination holding the same text is recognised, even as ciphertext via `decrypt`), move only after read-back, 10 MB cap, concurrency 3, cancel. 12 unit tests; `lib/dropEntries.ts` walks dropped folders (2 tests).
- Wired into the web/desktop drop: dropping a **folder** on the editor runs the pipeline (keep-both on collision) and shows a summary toast. Verified in the real app against an encrypted zero-knowledge vault, asserted from the server's disk (`desktop/e2e/import.mjs`). The drop is a synthetic event carrying a fake directory entry — a real OS drag cannot be scripted.

**Not built / not verified**
- Local + Vault panes, dragging between them, "Save to vault…", Shift-to-move UI, collision prompt with "apply to all", progress/cancel UI, summary link to the folder, converting the local tab after a move, a reverse "save a copy locally" export. The app runs one backend at a time, so a Local → Vault copy needs a second connection that does not exist yet.
- Plaintext and server-managed vaults were not run end to end. Account switcher, `tinker://` deep link, paste-a-key fallback UI, key label "Desktop" in the audit log (the label is currently the CLI host default) and the pre-1.0 server fallback are not done.
