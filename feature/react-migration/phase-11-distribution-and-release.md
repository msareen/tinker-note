# Phase 11 — Distribution & release

**Goal:** three independently versioned artifacts with a repeatable release path: web app, CLI, desktop.

## Artifacts

| Component | Package | Manifest | Tag | Distribution |
|---|---|---|---|---|
| App (web + server) | `@msareen/tinker-note` | `package.json` | `app-v*` | private, self-hosted, `bun run pm2:update` |
| CLI (+ MCP) | `@msareen/tinker-note-cli` | `cli/package.json` | `cli-v*` | npm (manual publish, as today) |
| **Desktop** | `@msareen/tinker-note-desktop` | `desktop/package.json` | `desktop-v*` | GitHub Releases installers + auto-update feed |

Tags stay prefixed; never a bare `vX.Y.Z`.

## Tasks
1. CI (GitHub Actions): matrix `windows-latest`, `macos-latest`, `ubuntu-latest` for `desktop:dist`; cache Bun/Electron; artifacts uploaded to a **draft** release; the job never publishes by itself.
2. Signing: Windows (Authenticode via cert in CI secrets or Azure Trusted Signing), macOS (Developer ID + notarisation), Linux (AppImage unsigned + checksums). Secrets only in CI; document how to build unsigned locally.
3. Update feed: `electron-updater` GitHub provider; release notes are the changelog; channel `stable` (optional `beta` pre-release).
4. Version compatibility contract: the desktop app reads `GET /api/version` `features` (e.g. `e2ee-v1`, `server-hono`) and shows "your server is too old for X" instead of failing; the desktop app and the server are versioned independently exactly like the CLI (same `undefined`-fallback rule for every field it consumes).
5. Extend the **`git-release` skill** (`.agents/skills/git-release/SKILL.md`, plus the `.claude/skills` stub if its description changes) with the `desktop-v*` component: preflight (clean tree, typecheck, desktop unit/e2e green, tag free) and refuse to tag until the draft release has all three platform installers attached.
6. Update AGENTS.md "Releases" table and Commands (`desktop:dev`, `desktop:dist`), add the Electron architecture section (security baseline, IPC, Local vs Connected, file association), and a `desktop/README.md` (install, file association, local mode, connecting to a server, troubleshooting).
7. Web build also remains an installable PWA; document the choice of PWA vs desktop (desktop is the one with OS file association and Local mode).
8. Test pyramid for the desktop (full strategy in `testing.md`; `desktop.yml` smokes the *packaged* app per OS before it is attached to a release): unit (IPC schemas, path grants, import pipeline) in `bun test`; Playwright-Electron e2e (`@desktop` tag) in CI; the Stagehand suites run against the desktop build for the shared UI (base-URL switch), the harness's recovery loop reused unchanged.
9. Telemetry: none. Update check hits GitHub only; document it.
10. Uninstall/data: where `userData` lives, how to wipe credentials (`safeStorage` entry), that Local files are never touched by uninstall.

## Acceptance
- A tagged `desktop-vX.Y.Z` produces signed installers for three OSes from CI, attached to a draft release; installing the previous version and updating works.
- `git-release` skill handles all three components and still refuses an unpublished CLI release.
- A user can go from zero to "double-click a `.md`, edit, drag into vault" using only the README.

## Rollback
Pull the release, publish the prior version to the updater feed; web and CLI unaffected.

## Status (react-migration branch)

**Written, not exercised:** `.github/workflows/desktop.yml` (checks → three-OS build matrix → packaged smoke per OS → checksums → **draft** release on a `desktop-v*` tag; never publishes; tag must match `desktop/package.json`), signing wired only through CI secrets (absent ⇒ unsigned), `dist` scripts use `--publish never`. **The workflow has never run**: it is unvalidated YAML on the macOS and Linux legs (the packaged smoke's exe paths for those, `xvfb-run`, and whether `notarize: true` tolerates missing Apple secrets are all assumptions).

**Built and tested:** `server-hono` added to `GET /api/version` `features`; the desktop reads it (`desktop/src/main/compat.ts`, 3 tests) and shows a one-time, non-blocking notice on an older server; `git-release` skill (+ `.claude` stub) extended with the `desktop-v*` component, including "refuse to publish the draft until all three platforms' installers are attached"; AGENTS.md (commands, Releases row, Desktop section), `desktop/README.md` (install, Local mode, connecting, import, data/uninstall, troubleshooting, no telemetry).

**Not done:** signing certificates and notarisation; the update feed end to end (previous → next version); beta channel; running the Stagehand suites against the desktop build; the user-data folder names in the README are Electron's defaults and were not checked on macOS/Linux.
