# Phase 5 — Desktop hardening (D-01, D-02, D-03)

**Goal:** close the cheap local-attack doors in the Electron app and make its security claims true and tested. Ships as `desktop-v1.0.1`.

## Tasks
1. **Fuses (D-01, decision H9).** In `electron-builder.yml` set `electronFuses`: `runAsNode: false`, `enableCookieEncryption: true`, `enableNodeOptionsEnvironmentVariable: false`, `enableNodeCliInspectArguments: false`, `enableEmbeddedAsarIntegrityValidation: true`, `onlyLoadAppFromAsar: true`, `grantFileProtocolExtraPrivileges: false`.
   - `packaged.mjs` currently attaches with Playwright, which needs the inspect fuse. Use an **unpacked test build** (`dist:dir` with the fuses overridden by an env flag, never in the shipped config) for the interaction checks, and add a separate check that reads the **shipped** exe's fuse wire and asserts the values above.
   - Verify `node-pty` (in `app.asar.unpacked`) still loads under `onlyLoadAppFromAsar` on all three platforms in CI; if not, scope the exception rather than dropping the fuse.
   - Cookie encryption changes how `session` cookies are stored; the app keeps its own jar in main, so confirm nothing depends on the old store.
   - Fix the README line "Electron fuses set" to match, with the exact list.
2. **System terminal launcher (D-02).** `desktop/src/main/local/systemTerminal.ts`: resolve `cmd.exe`, `powershell.exe` and `wt.exe` to absolute paths (`%SystemRoot%\System32\…`, `WindowsPowerShell\v1.0\…`, the `WindowsApps` alias via `where` run with a neutral cwd), spawn those, and pass the folder through the terminal's own argument (`wt -d`, `cmd /k cd /d`, `powershell -NoExit -Command Set-Location -LiteralPath`) with quoting that cannot be broken by the folder name. Set `NoDefaultCurrentDirectoryInExePath=1` in the child environment. Keep the folder out of any command line string built by concatenation. Add a unit test with a planted `cmd.exe` in a temp folder.
3. **DevTools (D-03).** Remove `toggleDevTools`/`forceReload` from the packaged menu (keep in development), so "paste this in the console" cannot reach the terminal bridge.
4. **Proxy headers (D-03).** Apply the same CSP and `nosniff` wrapper to proxied `/api/*` responses that `app://` files get, and make `decideNavigation` refuse top-level navigation to `app://tinker/api/*`.
5. **Server URL change (D-03).** `settings:set` with a new `serverUrl` from the page requires a native confirmation dialog in main (`dialog.showMessageBox`), naming the old and new host. Changes from the main-process UI (File menu, Settings → Desktop) are already user-driven and skip it.
6. **Local-mode writes (D-03).** In `localFs.ts` refuse `rename`/`update`/`create` onto hidden segments (e.g. `.git/hooks`) and onto non-note extensions unless the file already exists with that extension; keep `.bak` creation but document it.
7. **Terminal consent in Local mode (D-03).** Decide: native confirmation once per window for the integrated terminal in Local mode too, with the existing "Always allow" tick-box. Recommendation: yes for the **first** terminal after a page load that did not originate from a user keypress; simplest rule is the same prompt as connected mode, once per session.
8. **Spellcheck.** Turn off `spellcheck` download from Google on Linux or document it.

## Compatibility
- First install of a build with changed fuses is a manual reinstall for users on 1.0.0; the in-app updater can deliver it on Windows/Linux (the fuses live in the new binary), but `onlyLoadAppFromAsar`/integrity changes must be tested with a real 1.0.0 → 1.0.1 update before release.
- Everything else is behavioural and invisible to the user except the new prompts.

## Tests
`bun test desktop` (launcher resolution, local write rules, `settings:set`, proxy headers); `packaged.mjs` fuse assertions on all three platforms; `desktop/e2e/{smoke,start,local,workspace,connected,terminal-online}.mjs` still pass on the test build.

## Acceptance
- Fuse assertions pass in CI for Windows, macOS and Linux; terminal still works packaged (this was fragile before: `spawn-helper` permissions on macOS).
- A real update from the published 1.0.0 to the 1.0.1 build is exercised on Windows before the release is published (also validates the updater, which has never run against a real release).

## Rollback
Revert the PR and re-release; fuses are per-build, so the previous installer is unaffected.

## Open questions
- Is the extra terminal prompt in Local mode acceptable friction? Default off (current behaviour) until decided.

## Status
Not started.
