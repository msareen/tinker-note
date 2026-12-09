# Phase 1 — Standalone API server

**Goal:** serve all 47 handlers from a non-Next process, while the Next app keeps working unchanged (dual-run).

## Scope
`server/` (Hono), `lib/http.ts` shim, route table. Handlers are **not moved or rewritten**. Auth still uses next-auth (Phase 2 replaces it); the new server calls the same `requireAuth()`.

## Tasks
1. `lib/http.ts`: re-implement only what handlers use — `NextResponse.json/redirect/next`, `new NextResponse(body, init)`, cookie get/set helpers, a `NextRequest`-compatible wrapper exposing `nextUrl`, `cookies`, `headers`. Codemod `from 'next/server'` → `from '@/lib/http'` (51 sites). Under Next, `lib/http.ts` re-exports the real classes (flag-selected) so the dual-run is trivially safe.
2. `lib/headers.ts` replacing the 3 `next/headers` uses with a request-scoped accessor (`AsyncLocalStorage`) so library code (`audit.ts`'s `detectVia`, etc.) keeps working without Next.
3. `server/routes.ts`: generate the method+path → handler table from the `app/api/**/route.ts` tree (dynamic segments, catch-alls such as `[...nextauth]` excluded until Phase 2). A script fails CI if a route exists in one and not the other.
4. `server/index.ts`: Hono app, request logging (`logApi`), body-size limits equal to Next's current effective limits (media upload ~100 MB; write a test), graceful shutdown, `--port`, `ORGANIZER_DIR` handling identical to today including the shell-variable precedence warning in AGENTS.md.
5. Dev flow: `bun run dev` can start the new server alone on a port; Next remains `bun run dev:next` for the dual-run period.
6. Per route family, run the matching `api-tests` and Gherkin `@api` scenarios against the new server: files/folders/rename/copy, media, recycle, order/app-state, manifest, vault/*, keys, audit, search, render, blog/share, ai/* (mocked), admin.
7. Streaming/response parity: `GET /api/media` Range requests, `ETag`/304, `Content-Disposition`, binary bodies.

## Acceptance
- Every `api-tests` script and every `@api` scenario for covered routes gives identical status + `error` to the Phase 0 baseline against **both** servers.
- Route-table check passes; no handler imports `next/*` except through `lib/http.ts` and the auth modules (Phase 2).
- Loadtest p50/p95 within the Phase 0 numbers (±10%).

## Tests
Unit: `lib/http.ts` (cookie parsing, `nextUrl` query handling, redirect status codes). Integration: handler table vs filesystem. Contract: golden response snapshots from Phase 0 step 4.

## Rollback
Drop `server/`; the codemod is mechanical and `lib/http.ts` re-exports Next's classes under Next.

## Open questions
- Any handler relying on Next's automatic response compression or caching of `GET` responses? (Phase 0 inventory answers this.)
