# Conventions for the Gherkin suite

Run every feature against a **throwaway server**, never your live vault:

```bash
env ORGANIZER_DIR=/tmp/e2ee-test-vault bun run dev --port 3097
```

Start the server with `NEXTAUTH_URL=http://localhost:3097` and a `NEXTAUTH_SECRET`; every scenario needs a signed-in session (register an account at `/register`, approve it in `.users.json`).

## Vocabulary

| Term | Meaning |
|---|---|
| fresh vault dir | delete `ORGANIZER_DIR`, restart the server |
| Vault Password | `correct horse battery staple` unless a scenario says otherwise |
| the recovery key | the `XXXX-XXXX-…` string shown once at vault creation; the runner must capture it |
| on disk | read the file under `ORGANIZER_DIR/<user dir>/` directly, bypassing the app |
| an envelope | file whose line 1 is `---` and line 2 is `tnk: <n>` |
| fully-enrolled | `.vault.json` exists with `enrollment.state = "done"` |

## Tags

- `@smoke` — run on every change (one per feature, fast)
- `@ui` — driven in a browser by `playwright-cli`
- `@api` — HTTP only; use playwright's request context
- `@cli` — shells out to `tinkernote`
- `@two-clients` — needs two browser contexts
- `@login-password` — email/password account (registration/login flows themselves)
- `@manual` — needs a human or OS feature

## Running with playwright-cli

Map steps to playwright actions; keep one browser context per "client". Capture the recovery key from the DOM on the "Save your recovery key" screen and store it in a variable for later scenarios. For "on disk" steps use a small helper that reads `ORGANIZER_DIR` directly.

## Runner notes (learned from the first browser run)

- **Reload re-locks the vault.** After a reload or goto, expect the unlock gate and re-enter the Vault Password; the active tab is not restored.
- **Drag and drop needs real pointer movement.** `playwright-cli drag` can update the sidebar without the server receiving the move. Use mousemove, mousedown, several mousemove steps of more than 5px, then mouseup.
- **The URL is always `/editor`.** The active note is kept in sessionStorage; there are no per-note URLs.
- **Settings** opens from the gear button; the drawer can be off-screen at 1280px. The context-menu **Rename** is a native `prompt()`: accept it with `dialog-accept <text>`.
- **Sign out** may need a DOM-level click if the first click does not navigate.
- **Never run `playwright-cli close-all`** when several testers share a machine; it closes every session. Close only your own with `-s=<name>`.
- **Messages seen in the real UI:** "Incorrect password", "Incorrect email or password.", "Recovery failed. Please try again.", "Invalid pairing code", "Incorrect current password".
- **Tags:** `@pending` marks a scenario for a feature the app does not have yet.
