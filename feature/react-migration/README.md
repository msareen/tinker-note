# react-migration

Move tinker-note from Next.js to a plain React SPA plus a small standalone API server, then use that to ship a **desktop app (Electron)** with a local-first mode, and add an **HTML view/inline editor**.

> Status tracker. `design.md` holds the architecture and the decisions (with the alternatives rejected); each phase file holds scope, tasks, acceptance and rollback. Check the table below for current status before trusting any single file.

## Why

Next.js is doing three jobs here that a SPA does not need it for: rendering (the editor is fully client-side, `'use client'` on 62 files), routing (9 app pages), and hosting 47 API route handlers. Of these only the API is load-bearing. Everything the app *does* (notes, E2EE, sync, CLI, MCP) stays; what changes is the container.

Goals, in order:

1. **Behaviour parity.** Same URLs, same REST API, same on-disk formats, same crypto, same CLI/MCP. The CLI and any old client must not notice.
2. **One codebase, three artifacts:** web server (self-hosted), CLI (`cli-v*`, unchanged), desktop (`desktop-v*`, new).
3. **Desktop local mode:** open `.md` files from the OS, edit them in place on disk, drag them into a vault when wanted. Also usable as a plain personal editor with no server and no account. Local mode is **desktop-only**: its code lives in `desktop/` and the web build never contains it (D9).
4. **HTML files:** render a `.html` note, and edit simple ones inline.

Non-goals: changing the data model, the envelope format, the REST contract, or the auth semantics; a React Native client (the REST API stays RN-friendly, as before); real-time collaboration.

## Phases

| # | Phase | Outcome | Status |
|---|---|---|---|
| 0 | [Baseline & safety net](phase-0-baseline-and-safety-net.md) | Recorded pass/fail baseline of every existing suite on Next; decisions D1–D4 confirmed | done |
| 1 | [Standalone API server](phase-1-standalone-api-server.md) | All 47 handlers served by a non-Next server; Next still works via wrappers | done |
| 2 | [Auth without next-auth](phase-2-auth-without-next-auth.md) | Own session layer + middleware replacing `proxy.ts` | done |
| 3 | [Vite SPA client](phase-3-vite-spa-client.md) | Editor and auth pages run on Vite + React Router; PWA parity | done |
| 4 | [Public server-rendered pages](phase-4-public-pages.md) | `/blog`, `/discover`, `/share`, `/share-target` served by the new server | done |
| 5 | [Cutover & cleanup](phase-5-cutover-and-cleanup.md) | Next removed; one process serves SPA + API; parity gate passed | done (parity verified; see report) |
| 6 | [Backend abstraction](phase-6-backend-abstraction.md) | Client talks to a `NotesBackend` interface (HTTP implementation only) | done |
| 7 | [Electron shell](phase-7-electron-shell.md) | Signed desktop app that runs the SPA, connected to a server or embedded one | built + verified on Windows (unpacked); installers, signing, macOS/Linux, embedded server not done |
| 8 | [Local mode & file association](phase-8-local-mode.md) | Double-click a `.md`, edit it on disk; recents; folder workspaces | built + verified on Windows; OS-level association and macOS/Linux unverified; a few gaps listed in the phase file |
| 9 | [Drag to vault & connected mode](phase-9-drag-to-vault.md) | Drag local files/folders into a vault (encrypted when unlocked); desktop login | Part A (browser sign-in) done; Part B pipeline + folder drop done; Local/Vault panes, move UI, prompts not built |
| 10 | [HTML view & inline editing](phase-10-html-view-and-editing.md) | Render `.html`, source view, inline edit for simple documents (web and desktop) | done (see status in the phase file) |
| 11 | [Distribution & release](phase-11-distribution-and-release.md) | `desktop-v*` pipeline, installers, updater, docs, AGENTS.md releases table | workflow, compat check, skill and docs written; the workflow has never run, no signing |

Test strategy: [testing.md](testing.md). Phases 0–5 are the migration proper and ship as one release (`app-v1.0.0`). Phases 6–11 are additive and each releasable. 6 is the only one that touches the client's internals broadly, which is why it comes before anything desktop-specific.

## Implementation status (2026-12-09, branch `react-migration`, uncommitted)

Phases 0-6 are implemented. Verified: `tsc` clean, `bun test` 581 pass / 0 fail, `e2ee-tests/api-tests/contract.ts` identical to the Next baseline on 202 of 204 requests (the other two differ only in runtime error wording), api-test scripts identical on both servers, Stagehand deterministic suites 10 passed / 1 skipped, plus manual playwright-cli flows (login, register, vault, editor, rotation, search, settings, CLI login).

Phase 6 is done: order/pin/recents moved behind the backend, the sync engine now lives in `lib/backend/sync/` with tests on `MemoryBackend`, and 401 handling is injected.

Not verified: Google OAuth (needs a mocked IdP), Gherkin files 02-08 and 11-13 (no Stagehand suites yet), load/memory comparison, remote MCP through the `/mcp` proxy.

Bug found by the parity run and fixed: Vite does not polyfill `Buffer`, so `gray-matter` failed and frontmatter appeared as body text; `src/polyfills.ts` fixes it.

### Phases 7-11 (2026-12-09)

Verified on this Windows machine: `bun test` 708 pass / 0 fail; `tsc` clean for root, `desktop/` and `cli/`; Playwright-Electron e2e: `smoke` 15, `local` 25, `connected` 15, `auth` 14, `import` 7 (connected ones against a throwaway server and organizer dir, results asserted from disk); `packaged.mjs` on the unpacked build; HTML corpus and patcher tests. **Not verified:** any installer, code signing, the CI workflow, macOS, Linux, OS-level file association, auto-update against a real release, Google OAuth, and a real (non-synthetic) OS drag of a folder.

## The parity gate

Full strategy (targets, layers, Gherkin↔Stagehand sync, CI, exit criteria) is in [`testing.md`](testing.md). Summary:

"Everything else remains exactly the same" is only a claim until it is measured. Every phase from 1 on must leave these green, compared against the Phase 0 baseline (a *new* failure is a regression; a baseline failure is not):

1. `bun test` (root; it already runs `cli/`, `cli/mcp/` and `connected-lib/` tests)
2. `e2ee-tests/api-tests/run-all.sh` against a fresh throwaway server (today it covers only version, vault CRUD, enrollment/disable guardrails and auth decoys; Phase 0 widens it)
3. Stagehand suites (`e2ee-tests/stagehand/`, `@smoke` first, then full)
4. CLI against the new server: `tinkernote whoami`, `sync`, `mcp` tool calls, browser login
5. The Gherkin `@api` scenarios for the area a phase touched

The Gherkin catalogue and the Stagehand harness are the migration's test oracle; keep them runner-agnostic (they say `bun run dev --port 3097`; the script names survive the migration on purpose, see D7).

## Plan review (2026-12-09)

Checked against the repo at `99d0707`. Corrections applied across the files:

- **Counts refreshed:** `'use client'` 62 (was 59); `getServerSession`/`getToken` callers 6 (was 8); files importing `next*` ~80 (was ~121); `next/image` is not used; `next/dynamic` is the four editor/dock panes in `AppShellDesktop`/`AppShellMobile`, not `MermaidLoader`.
- **Workspaces:** `cli/` became a bun workspace (`911d5fc`), so "no workspaces" no longer holds; `desktop/` joins the root `workspaces` like `cli/`, `connected-lib/` stays a plain folder.
- **Phase 1 could not have served cookie sessions:** `getSession()` is `getServerSession(authOptions)` with no arguments, which only works inside Next's request scope. Phase 1 now adds a cookie bridge that decodes the existing session cookie.
- **Session continuity (D3):** the own layer can read the next-auth v4 cookie, so the forced re-login becomes a fallback rather than the plan.
- **`NEXTAUTH_SECRET` does more than sessions:** it also keys the recovery challenges and the decoy salts. It must not change during the migration.
- **Body size:** Next sets no body limit on route handlers. The 100 MB cap is in the media upload handler itself, so the new server must not add a lower one. Next's default response compression needs an equivalent.
- **Build step:** `build` also runs `customization/customization.js`, which patches the manifest and icons; the Vite build must keep it.
- **`dev` stays Next until the SPA exists:** the Stagehand harness starts the full app through `bun run dev --port`, so the new server gets `dev:server` in Phases 1–2.
- **`@api` Gherkin scenarios have no executor yet**, and only 5 `api-tests` scripts exist. Phase 0 must build both before a baseline means anything.
- **Phase 9 desktop unlock:** the X25519 wrap from CLI login belongs to the credential held by the main process; it is not the renderer's device wrap. Clarified.

## Plan update (2026-12-09): desktop code boundary

Added D9: the desktop renderer reuses the shared SPA (editor, tree, tabs, search) through an `AppHost` seam, while everything Local-mode (`LocalFsBackend`, file dialogs, recents, watcher, `local-media://`, Local pane, drag-to-vault UI) lives in `desktop/`. Shared code never imports `desktop/` or `electron`; a CI check enforces it. Phases 6–9 and `testing.md` updated to match.

## Order of risk

Highest risk first, so surprises come early: **auth** (cookie/JWT format, lockout, `getServerSession` callers) → **handler portability** (anything using `next/headers`, `cookies()`, streaming, `NextResponse` helpers) → **service worker/PWA** (silently breaks offline) → SSR pages (SEO/OG) → everything else.

## Rollback

Work happens on a long-lived `react-migration` branch. Until Phase 5 the Next app keeps working at every commit (Phase 1 wraps handlers rather than moving them), so any phase can be abandoned without a revert. After Phase 5 the rollback is the previous `app-v0.x` tag, which is why the data formats must not change.

## Conventions

Phase files follow `feature/e2ee-vault/`: **Goal · Scope · Tasks · Acceptance · Tests · Rollback · Open questions**. Update the status table when a phase lands. Per AGENTS.md: nothing is committed or pushed without explicit permission.
