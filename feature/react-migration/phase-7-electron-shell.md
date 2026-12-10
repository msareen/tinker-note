# Phase 7 — Electron shell

**Goal:** a signed, auto-updating desktop app that runs the same SPA, connected to a remote server. `desktop/` is its own package, built like `cli/` (relative-path imports, bundled).

## Layout
```
desktop/
  package.json            name: @msareen/tinker-note-desktop (private; artifacts via GitHub Releases)
  src/main/               app lifecycle, windows, menu, protocol, updater, ipc
  src/preload/            contextBridge: the only API the renderer sees
  src/renderer/           desktop entry: mounts the shared SPA with `desktopHost` (D9); Local mode UI lives here
  src/shared/             IPC types (used by main, preload and src/renderer only, never by root shared code)
  electron-builder.yml
```

## Tasks
1. Scaffold with `electron-vite`; the renderer is `desktop/src/renderer/main.tsx`, which imports the shared app from the root by relative path/alias (like `cli/` imports `connected-lib/`) and passes `desktopHost`. The root web build is not reused as-is, so desktop-only code never enters it. `bun run desktop:dev|build|dist` at the root.
2. **Security baseline** (non-negotiable, tested): `contextIsolation`, `sandbox`, `nodeIntegration: false`, `webSecurity` on, no `remote`, CSP via headers on the `app://` protocol, `will-navigate`/`setWindowOpenHandler` locked (external `https:` → `shell.openExternal`, everything else denied), permission requests denied except clipboard/mic (voice notes) with a prompt.
3. Serve the SPA from a privileged `app://` scheme; register it as secure/standard so IndexedDB, `crypto.subtle` (the E2EE keyring needs it) and `fetch` behave as on https. Disable the service worker in Electron.
4. Window state persistence, single-instance lock (`requestSingleInstanceLock`), application menu (File/Edit/View/Window/Help with the editor's shortcuts), tray not needed in v1, dark/light follows the app theme, zoom.
5. Server connection: settings screen "Server URL" (default none = Local mode only). The renderer's `HttpBackend` base URL is configurable (`apiBase`); CORS is avoided by routing requests through the main process (`ipc fetch` with the credential, Phase 9) rather than enabling wide CORS on the server.
6. Crash reporting off by default; logs to `userData/logs` with rotation, never containing note content or credentials.
7. Auto-update with `electron-updater` against GitHub Releases; channel `stable`; update prompt not forced; downgrade protection.
8. Packaging: Windows NSIS (+ portable zip), macOS dmg (universal, notarised), Linux AppImage + deb. Code-signing configuration present but secrets come from CI, never the repo.
9. Typed IPC with schema validation (zod, already a dev dep in `cli/`) on both sides; every handler validates its arguments and the sender frame.

## Acceptance
- App launches on Windows (primary), macOS, Linux; loads `/editor` from `app://`; unlock/create/save works against a throwaway server.
- Security checklist test (Playwright `_electron`): no `require` in the renderer, navigation to a foreign origin blocked, `window.open` denied, CSP header present.
- The Stagehand/Gherkin UI suites can target the desktop build with a base-URL switch (smoke subset).

## Tests
Playwright with `_electron.launch`; unit tests for IPC schemas and the protocol handler (path normalisation: `app://x/../../etc/passwd` must 404).

## Regression
Add the `desktop-connected` target to the harness (attach over CDP, same `Client` API) and run `@desktop-applicable` scenarios on it, starting with `@smoke`; they must give the same results as `web-prod`. Test-only IPC hook (`TINKER_E2E=1`) for native dialogs, absent from release builds (assert in the packaging test).

## Acceptance (boundary)
- Web `dist/` contains no desktop marker strings (`LocalFsBackend`, `tinkerDesktop`); the desktop renderer bundle does.

## Rollback
Additive; `desktop/` can be deleted without affecting web.

## Open questions
- Embedded server in a utility process now or later (design §4)? Recommendation: later, behind the `capabilities` seam, only if wanted after Phase 9.

## Status (react-migration branch)

**Built and verified on Windows:** `desktop/` (electron-vite 6, Electron 45, electron-builder 26): privileged `app://tinker` scheme served from the bundle, main-process `/api` proxy with a cookie jar and origin rewriting, CSP by headers, navigation/window-open/permission lockdown, contextIsolation + sandbox with a dependency-free preload, zod-validated and sender-checked IPC, settings/window-state/scrubbed logs, native menu, `electron-updater` wiring (check runs; no feed published yet), single instance, Electron fuses, `TINKER_E2E` hook disabled when packaged. Evidence: `bun test desktop` (55 tests), `desktop/e2e/smoke.mjs` (15 checks), `connected.mjs` (register, sign in, unlock, save as envelope, rename, reload), `packaged.mjs` against the unpacked build (`dist:dir`).

**Not verified:** installers (`nsis`, `dmg`, `AppImage`, `deb`) were never produced or installed here, only the unpacked Windows app; macOS and Linux were not run at all; no code signing or notarisation; the update flow against a real release (previous version → new) was not exercised; the embedded-server option in the plan was not built.
