# react-migration — testing & regression strategy

**Principle:** the main app's behaviour is defined once, in the Gherkin catalogue (`e2ee-tests/gherkins/`), and executed by the same suites against every way the app is delivered. Moving to React, serving the SPA from a standalone server, and wrapping it in Electron must not change a single result. Electron adds scenarios; it never forks or weakens existing ones.

## 1. Targets: one suite, many deliveries

| Target | What is under test | Started by | Used in phases |
|---|---|---|---|
| `next` | today's app (the baseline) | `bun run dev|start --port 3097` | 0–4 (reference) |
| `server-only` | new API server, no UI (API contract layer only) | `bun run dev:server --port 3097` | 1–2 |
| `web-dev` | Vite client + new server | `bun run dev --port 3097` | 3–5 |
| `web-prod` | production build: SPA + service worker + server | `bun run build && bun run start --port 3097` | 3–5 onward (PWA/offline need this) |
| `desktop-connected` | Electron renderer talking to a throwaway server | Electron launched with `--server-url`, same server as `web-prod` | 7, 9 |
| `desktop-local` | Electron Local mode on a temp folder, no server | Electron launched with `--user-data-dir` + a temp workspace | 8, 10 |

Because Phase 5 keeps script names and ports (design D7), the harness already starts the server through `bun run dev|start --port`, so `next` → `web-dev` → `web-prod` needs **no suite changes**, only a different checkout. That is the whole point of keeping them.

Selecting a target: `E2E_TARGET=next|web-dev|web-prod|desktop-connected|desktop-local` (default `web-dev`). The harness's `Client.open()` returns the same `Client` API for all of them (Stagehand drives a Chromium page; for Electron it attaches to the app's renderer over CDP via `--remote-debugging-port`, behind the same interface). Native dialogs and file pickers use the in-page stubs for web and Electron's `dialog` mocked through a test-only IPC hook (enabled only when `TINKER_E2E=1`, compiled out of release builds).

## 2. Layers and who owns what

| Layer | Tool | Owns | Runs |
|---|---|---|---|
| Unit | `bun test` | pure logic: crypto, stores, `lib/http.ts`, auth verify, file-type registry, HTML eligibility/patching, IPC schemas, path grants, import pipeline | every push |
| API contract | `api-tests/*.sh` + `@api` Gherkin scenarios (curl / request context) | status + `error` for every route × credential, headers (`ETag`, `Cache-Control`), body limits | every push, **against `next` and `web-*`** |
| Browser e2e | Stagehand harness (deterministic first, Gemini recovery) | all `@ui` scenarios | `@smoke` per push, full nightly |
| Desktop e2e | same harness on `desktop-*` targets + Playwright-Electron for what Stagehand cannot reach (process-level: argv, `open-file`, second-instance, window/menu) | desktop-only scenarios | nightly + on `desktop/` changes |
| Cross-client | CLI + `tinkernote mcp` against the new server | login, `sync`, MCP tools, remote MCP | every push |
| Boundary | CI grep + bundle scan | shared code imports no `desktop/`/`electron`; web `dist/` has no desktop markers (D9) | every push |
| Non-functional | `scripts/loadtest`, bundle size, Lighthouse, `<head>` snapshots | latency, size, SEO | per phase gate |

Assertions stay deterministic everywhere (`fetch`/`fs`/DOM). The AI layer only repairs navigation, never masks a failure (see `stagehand/PLAN.md` §6). In CI a run that needed a flagged recovery fails.

## 3. Gherkin → Stagehand: keeping them in sync

The Gherkin files are the spec; the suites are the executable form. To stop drift:

1. **Scenario IDs.** Every Stagehand `test()` carries the Gherkin file and scenario title it implements (`covers: ['05#Disable encryption with …']`). A script (`e2ee-tests/scripts/coverage.ts`) parses the `.feature` files and the suites and emits a matrix: scenarios with no suite, suites pointing at a renamed/removed scenario, `@pending` scenarios that now pass.
2. **Coverage ratchet.** The matrix is committed as `e2ee-tests/COVERAGE.md`; CI fails if coverage of `@smoke` scenarios drops, or if a scenario is deleted without its suite entry.
3. **Spec change = suite change.** A PR that changes a `.feature` file updates the suite in the same PR (checked by the script above).
4. **Writing order for the missing suites** (from `stagehand/PLAN.md` §3): `@smoke` of every file first, then 02, 03, 05, 06a, 10–12 (the migration's blast radius), then 04, 06b–d, 07, 08, 13.

## 4. The regression workflow (what each phase must do)

For every phase from 1 on:

1. Before: run the parity gate on `next`, store the result (`feature/react-migration/baseline/<date>.json`). The first run **is** Phase 0's deliverable.
2. During: after each meaningful commit run `bun test` + `@api` + `@smoke` on the new target.
3. At the end of the phase: full suites on the new target, and compare with the baseline. The report lists, per scenario: `same-pass`, `same-fail (known)`, `NEW-FAIL`, `new-pass`. **Any `NEW-FAIL` blocks the phase.** `new-pass` on a `@pending` is recorded and the tag removed.
4. Differences are never "fixed" by editing the expectation unless the behaviour change was decided and written in `design.md`.

### Triage of the baseline
The Gherkins have never been executed. Phase 0 includes a **triage run** that classifies every failure as: spec error (fix the scenario), harness gap (fix the suite), app bug (tag `@pending` with a comment), or environment (document). Only after triage is "baseline" meaningful; otherwise migration regressions are indistinguishable from pre-existing spec mistakes.

## 5. What the migration changes in the suites

| Area | Change | Phase |
|---|---|---|
| `lib/server.ts` | passes through `bun run dev|start`; add `E2E_TARGET` (`server-only` uses `dev:server`); `web-prod` maps onto the existing `production` option (build + `start`), built once and reused | 1–3 |
| Cookie/auth steps (`lib/accounts.ts`) | forged-session helper builds a cookie with the **new** session format; keep a switch for the next-auth format while `next` is still a target, and keep one test that a legacy next-auth cookie is still accepted (D3 continuity) | 2 |
| Service-worker/offline scenarios (13) | run only on `web-prod`/`desktop-*` (SW disabled in Electron: offline there is backend-driven) | 3 |
| `NEXTAUTH_*` envs | names kept (D3), so nothing changes | — |
| Gherkin text | replace "Next dev server" wording, `_next/static` URLs, `/api/auth/*` NextAuth-specific shapes (`csrf`, `callback`) with the new equivalents; scenarios keep their intent | 2–3 |
| Router/URL steps | `/editor` stays the only editor URL; `/editor/<path>` stays 404 | 3 |
| Public pages | head snapshots from Phase 0 are compared byte-for-byte | 4 |

## 6. Desktop additions (new scenarios, new files)

- `14-desktop-local-mode.feature` (Phase 8): file association via argv/`open-file`/second-instance, grants and traversal, atomic save, external change with clean/dirty tabs, delete/rename on disk, recents, large file, CRLF preserved.
- `15-desktop-connected-and-import.feature` (Phase 9): browser login with deep link, keychain persistence, logout revokes, drag file/folder/collision/relative-images into plaintext, zero-knowledge and server-managed vaults (verified on disk, not in the UI), interrupted import resumes.
- `16-html-view-and-editing.feature` (Phase 10): render, modes, eligibility refusals, no-op edit byte-identity, sandbox escape attempts, encrypted vault, local mode.
- Existing scenarios tagged `@desktop-applicable` additionally run on `desktop-connected` (editor, tree, search, sync, E2EE, settings). Features that do not exist in Local mode (publish, share, recycle, vault security) are tagged `@connected-only` and skipped on `desktop-local`.

## 7. Non-regression checks that are not "a scenario"

- **Contract diff:** a script lists every route + method + status + `error` code from the Phase 0 baseline run; the same list from the new server must be a superset with no changed entries.
- **On-disk formats:** run the same script on a vault created by `next` and open it with `web-prod` (and vice versa), including `.vault.json`, `.users.json`, `.auth.json` (login must still work with the existing lockout state), `.api-keys.json`.
- **Cross-version clients:** the last pre-migration CLI release (`cli/package.json` is 0.6.0, latest tag `cli-v0.5.0`; use whichever is on npm) against the new server; new CLI against the old server; the desktop app against a pre-1.0 server (feature-probe fallback).
- **Bundle/perf budgets:** editor chunk ≤ baseline +5%, cold start and `GET /api/files|manifest` p95 ≤ baseline +10%.
- **Security regression:** CSP/headers on the app origin, `app://` path traversal, IPC argument validation, sandbox canary (Phase 7/10).

## 8. CI (does not exist yet — add in Phase 0/1)

- `ci.yml` on every push: install, typecheck (`tsc` root, `cli`, `desktop`), `bun test`, build (web), API contract tests against a throwaway server, `@smoke` Stagehand with `E2E_AI=0` (deterministic, no secrets needed, no flake from the model).
- `nightly.yml`: full Stagehand suites with `GEMINI_API_KEY` (AI recovery on, `CI=1` so flagged recoveries fail), all targets in a matrix (`web-prod`, `desktop-connected` and `desktop-local` on Windows + macOS + Ubuntu), loadtest, coverage matrix upload.
- `desktop.yml` (Phase 11): build installers, run the packaged app's smoke on each OS before attaching to the draft release.
- Flake policy as in `stagehand/PLAN.md` §9 (quarantine file with owner + expiry; a quarantined test cannot be the only coverage of a `@smoke` scenario).

## 9. Exit criteria for the whole migration

1. Triage complete; baseline stored.
2. For every scenario that passed on `next`: passes on `web-prod`.
3. `@desktop-applicable` scenarios pass on `desktop-connected`.
4. Contract diff clean; cross-version client matrix green; budgets met.
5. Coverage matrix: ≥ 95% of non-`@pending`, non-`@manual` scenarios have an executable test, 100% of `@smoke`.
