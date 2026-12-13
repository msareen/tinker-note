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
**Implemented, uncommitted** (2026-12-13), verified on Windows only. `bun test desktop` 111 pass (new: `desktop/src/main/phase5.test.ts`), desktop typecheck clean, Electron e2e `smoke start local workspace` and (against a throwaway server) `connected auth import terminal-online` all pass; the shipped exe starts and creates its Welcome note.

What changed:
1. **Fuses (D-01)**: `electronFuses` in `desktop/electron-builder.yml` exactly as planned. `e2e/fuses.mjs` (uses `@electron/fuses`, now a desktop devDependency) asserts them on the *shipped* binary; verified on the Windows build, and it fails on the test build's open inspect fuse, so the check discriminates. `e2e/packaged.mjs` needs the debugger, so it runs on `bun run --cwd desktop dist:test` (`electron-builder.test.yml`, output `release-test/`, ignored by git, identical except `enableNodeCliInspectArguments: true`). **node-pty loads and runs a shell from `app.asar.unpacked` under `onlyLoadAppFromAsar` on Windows** (the packaged terminal check passes); macOS and Linux are only exercised by CI. The workflow now builds the shipped installers, runs `fuses.mjs` on them, builds the test copy and runs `packaged.mjs` on that. No code depends on Chromium's own cookie store (the app keeps its jar), and nothing used `ELECTRON_RUN_AS_NODE`. README line replaced with the exact list.
2. **System terminal (D-02)**: `local/systemTerminal.ts`. Windows programs are absolute (`%SystemRoot%\System32\…`; Windows Terminal's alias through `where.exe` run from System32 and accepted only inside a `WindowsApps` folder); the folder is the child's working directory (and, for `wt`, one separate `-d` argument), never part of a command string; `NoDefaultCurrentDirectoryInExePath=1`; Electron/test/`NODE_OPTIONS` variables are stripped from the child. **Deviation:** instead of `cmd /k cd /d …` / `powershell … Set-Location`, the shells start with the folder as their working directory, which has no quoting to get wrong (`%VAR%` expands even inside cmd quotes). The old `cmd /c start "" …` string is gone. Tests include a planted `cmd.exe`/`powershell.exe` in the folder and a folder named `a & calc.exe; "x" %PATH%`.
3. **DevTools (D-03)**: no `toggleDevTools`/`forceReload` in a packaged menu, and a DevTools window opened any other way is closed.
4. **Proxy headers (D-03)**: proxied `/api/*` responses go through the same `withSecurityHeaders` (CSP, `nosniff`, no referrer) as the app's files; `decideNavigation` refuses top-level navigation to `app://tinker/api*`.
5. **Server URL (D-03)**: `settings:set` with a different non-empty `serverUrl` asks natively (naming both hosts); a refusal throws and nothing is saved. Disconnecting, re-saving the same address and other settings need no prompt. **Deviation:** it also asks when the change comes from Settings → Desktop or the Connect screen, because those are renderer pages and the main process cannot tell a click from script. A test run answers for itself (`TINKER_E2E_SERVER_CHANGE=deny`).
6. **Local-mode writes (D-03)**: create/update/rename-target/copy-destination refuse any hidden segment (`.git/hooks`, `.ssh`); a *file* rename must keep its extension or become a note name (`a.md → a.bat` refused; folders are unaffected). Not applied in single-file mode, where the user opened that exact file. `.bak` creation is unchanged (one per file per session, next to the original). Reads of hidden paths are still allowed (not in the plan).
7. **Terminal consent in Local mode**: **not changed**; still a product decision (see Open questions), the default stays off.
8. **Spellcheck**: documented in `desktop/README.md` (Linux, and Windows without the system checker, fetch Hunspell dictionaries from Google); not disabled, since that removes a feature.

Not done / not verified: the real **1.0.0 → 1.0.1 update on Windows** (needs a published release), the macOS and Linux fuse and terminal runs (CI), the `onlyLoadAppFromAsar` + integrity behaviour of an *updated* install. Bump `desktop/package.json` to 1.0.1 only when cutting the release (not done here). First install of a fused build over 1.0.0 should be tested before publishing.
