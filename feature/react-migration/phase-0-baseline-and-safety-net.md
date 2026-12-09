# Phase 0 — Baseline & safety net

**Goal:** know exactly what "unchanged" means before touching anything, and lock decisions D1–D4.

## Scope
No product code changes. Measurement, inventory, decisions, branch.

## Tasks
1. Create branch `react-migration`; tag current master `pre-react-migration`.
2. **Triage the suites first.** The Gherkins and Stagehand suites have never run to completion. Execute them on `next` and classify every failure as spec error / harness gap / app bug (`@pending`) / environment (see `testing.md` §4). Write the missing `@smoke` Stagehand suites for every feature file (today only `00-harness-selfcheck`, `01-vault-creation` and `10-notes-files` exist).
2a. **Build the API contract layer, which does not exist yet.** No runner executes the `@api` Gherkin scenarios, and `e2ee-tests/api-tests/` has only five scripts (version, vault CRUD, enrollment and disable guardrails, auth decoys). Add a request-context runner for `@api` scenarios, or `api-tests` scripts, for every route family Phase 1 lists (files/folders/rename/copy, media, recycle, order/app-state, manifest, keys, audit, search, render, blog/share, ai, admin). Without them, Phase 1's acceptance cannot be measured.
2b. **Record the baseline** on the current Next build, against a throwaway server (`env ORGANIZER_DIR=… bun run dev --port 3097`): `bun test` (root; already includes `cli/` and `connected-lib/`), `e2ee-tests/api-tests/run-all.sh`, Stagehand `@smoke` then full. Save a machine-readable result (pass/fail/recovered per test) to `feature/react-migration/baseline/`. Known-red tests are the baseline, not regressions.
3. **Inventory every `next*` dependency** into a table (file → import → replacement): `next/server` (51), `next-auth/react` (13), `next/navigation` (13), `next-auth` (9), `next/link` (7), `next/headers` (3), `next/dynamic` (2), `next/font/google`, `next/script`, `generateMetadata`, `notFound`, `redirect` (`next/image` has 0 uses). Flag handlers using anything beyond `Request`/`Response`. Already checked: no handler exports `runtime`/`dynamic`/`maxDuration` or uses `after()`. Every server-side session read goes through `getServerSession(authOptions)` with no arguments, so it depends on Next's request scope (see D2's session bridge).
4. **Capture golden outputs** that must not drift: `<head>` of `/blog/*`, `/discover`, `/share/*` (OG tags); response headers of `GET /api/media` (`ETag`, `Cache-Control`); the `/api/*` status-code + `error` matrix from the Gherkin `@api` scenarios; the PWA manifest and SW cache names.
5. **Measure** for later comparison: cold start, `GET /api/files` and `/api/manifest` latency (reuse `scripts/loadtest`, `docs/performance-report.md`), JS bundle size of `/editor`.
6. **Confirm decisions** D1 (Vite + React Router), D2 (Hono, handler shim), D3 (own auth via jose+arctic, fallback `@auth/core`), D4 (SSR for public pages). Record the answers in `design.md`.
7. Decide the version story: the migration lands as `app-v1.0.0`; the REST contract is declared stable from there (a `features` entry in `GET /api/version`, e.g. `server-hono`, helps clients tell).

## Acceptance
- Triage done; every remaining failure is classified; `e2ee-tests/COVERAGE.md` generated.
- CI exists (`ci.yml`: typecheck, `bun test`, API contract tests, `@smoke` with `E2E_AI=0`).
- Baseline file committed (with permission) and reproducible by one command.
- Inventory table complete: no unknown `next*` import remains unclassified.
- D1–D4 answered in writing.

## Rollback
Delete the branch; nothing shipped.

## Open questions
- Is Bun required on the server host, or must it also run on plain Node (affects `Bun.*` use in scripts only)?
- Any deployment besides pm2 + Cloudflare Tunnel that depends on Next's standalone output?
