# Phase 1 — Standalone API server

**Goal:** serve all 47 handlers from a non-Next process, while the Next app keeps working unchanged (dual-run).

## Scope
`server/` (Hono), `lib/http.ts` shim, route table. Handlers are **not moved or rewritten**. Auth still uses next-auth (Phase 2 replaces it); the new server calls the same `requireAuth()`.

## Tasks
1. `lib/http.ts`: re-implement only what handlers use — `NextResponse.json/redirect/next`, `new NextResponse(body, init)`, cookie get/set helpers, a `NextRequest`-compatible wrapper exposing `nextUrl`, `cookies`, `headers`. Codemod `from 'next/server'` → `from '@/lib/http'` (51 sites). Under Next, `lib/http.ts` re-exports the real classes (flag-selected) so the dual-run is trivially safe.
2a. **Cookie-session bridge.** `getSession()` (`lib/auth.ts`) calls `getServerSession(authOptions)`, which reads cookies through Next's request scope and fails under Hono. On the new server, resolve the session by `next-auth/jwt` `decode()` of the session cookie (handle the `__Secure-` prefix and chunked `.0/.1` cookies), then run the same `jwt` callback enrichment and the same approval gate. Under Next, keep calling `getServerSession`. Test: a cookie minted by the Next app authenticates on the new server.
2. `lib/headers.ts` replacing the 3 `next/headers` uses with a request-scoped accessor (`AsyncLocalStorage`) so library code (`audit.ts`'s `detectVia`, etc.) keeps working without Next.
3. `server/routes.ts`: generate the method+path → handler table from the `app/api/**/route.ts` tree (dynamic segments, catch-alls such as `[...nextauth]` excluded until Phase 2). A script fails CI if a route exists in one and not the other.
4. `server/index.ts`: Hono app, request logging (`logApi`), no lower body-size limit than today. Next imposes none on route handlers; the 100 MB cap is `MAX_SIZE_BYTES` inside `app/api/media/upload/route.ts`, so a 100 MB upload must reach the handler and a larger one must get the handler's own error (write a test). Response compression equal to `next start`'s default (gzip for compressible responses, never for Range/media bodies), graceful shutdown, `--port`, `ORGANIZER_DIR` handling identical to today including the shell-variable precedence warning in AGENTS.md.
5. Dev flow: the new server runs as `bun run dev:server --port N`. `bun run dev` stays `next dev` until Phase 3 (D7): the Stagehand harness starts the full app through it, and the new server has no UI yet.
6. Per route family, run the matching `api-tests` and Gherkin `@api` scenarios (built in Phase 0, task 2a) against the new server: files/folders/rename/copy, media, recycle, order/app-state, manifest, vault/*, keys, audit, search, render, blog/share, ai/* (mocked), admin.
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
- Answered: no handler uses route segment config or `after()`; `next start` compresses by default (covered by task 4). Re-check `GET` caching headers per route against the Phase 0 golden snapshots.
