# Phase 3 — HTTP hardening (S-04, S-05, S-07, part of S-11)

**Goal:** a baseline of response headers, a trustworthy client IP for rate limiting, bounded request bodies on unauthenticated routes, and no off-site redirects.

## Tasks
1. **Header middleware** (`server/securityHeaders.ts`, mounted early in `server/app.ts`):
   - All responses: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera/geolocation off; microphone `self` for voice notes), `Cross-Origin-Opener-Policy: same-origin`.
   - `Strict-Transport-Security` only when the app origin is https (`APP_URL`/`NEXTAUTH_URL`).
   - `frame-ancestors 'none'` (and `X-Frame-Options: DENY`) for the editor, login and API; the share/blog pages may stay embeddable only if a product reason is recorded.
   - CSP for **server-rendered public pages**: `default-src 'self'; script-src 'self' 'sha256-<theme-init>'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'` (inline style is still needed for the shell; revisit after Phase 2 drops `style` from content), `object-src 'none'`, `base-uri 'none'`.
   - CSP for the **SPA shell**: introduce as `Content-Security-Policy-Report-Only` first, measure what Vite, the service worker and Mermaid need, then enforce in a follow-up commit once a full e2e run is clean.
2. **Trusted client IP (S-05, decision H7).** `lib/clientIp.ts` replaces the `X-Forwarded-For` parsing in `lib/rateLimit.ts`. Env `TRUST_PROXY=cloudflare|<hops>|none` (default `none`: socket address). Document it in `docs/setup-cloudflair-tunnel.md` and `bun run setup`; the live server behind the tunnel sets `cloudflare`.
3. **Rate-limit store.** Cap the bucket map (LRU, e.g. 10,000 keys), expire entries, and never key on attacker-chosen unbounded strings without a length cap.
4. **Body limits.** Keep `maxRequestBodySize` for authenticated upload routes; add a per-route cap (a few KB) for `/api/auth/*`, `/api/cli-auth`, `/api/vault` PUT, and JSON note routes (bounded by the existing note size rule), enforced before `request.json()`/`formData()`.
5. **Redirects (S-07).** In `server/app.ts` build the trailing-slash 308 from a normalised path (collapse leading slashes, require a single leading `/`) and add a test for `//evil.example/`, `/\evil.example/`, and `/%2f%2fevil.example/`.
6. **App origin (S-11 part).** `lib/appUrl.ts`: do not fall back to `X-Forwarded-Host` unless `TRUST_PROXY` is set; refuse to build absolute links from an untrusted Host. `Secure` cookies when the request is https per the trusted proxy setting, not only when `NEXTAUTH_URL` starts with `https://`.
7. **Origin check on state-changing cookie-auth requests.** For `POST/PUT/PATCH/DELETE` with cookie auth (no `Authorization` header), require `Origin` (or `Sec-Fetch-Site: same-origin`) to match the app origin. Bearer-authenticated requests are exempt. This closes the "SameSite=Lax only" gap.

## Tests
- Headers present on `/`, `/editor`, `/discover`, a blog post, `/api/version`, and a media response; HSTS only under https.
- Rate limit: a spoofed `X-Forwarded-For` does not change the bucket by default; with `TRUST_PROXY=cloudflare` the `CF-Connecting-IP` value does; the map stays under its cap under a flood of distinct keys.
- A 1 MB body to `/api/auth/register` is refused with `413` without being parsed.
- Redirect cases above return a same-origin `Location` or `404`.
- Cross-origin `POST /api/files` with a session cookie is refused; the same call with a bearer assertion works.
- Browser check: the SPA loads, unlocks a vault and saves a note with the report-only CSP and **no** violations reported (read from the console / `report-uri` sink in the test server).

## Acceptance
- All tests pass; `bun run build` and the web e2e scripts pass.
- The CSP for the SPA is enforced only after a clean report-only run, in a separate commit that is easy to revert.

## Rollback
Each item is independent middleware or a small function, so revert the single commit. There is deliberately no "headers off" switch: a switch like that tends to get left on. `TRUST_PROXY` defaults are safe if unset.

## Open questions
- Do blog or share pages need to be embeddable in other sites (`frame-ancestors`)? Default: no.
- Is the live server always behind Cloudflare? If it can also be reached directly, `TRUST_PROXY=cloudflare` would trust a spoofed header on the direct path; restrict the direct listener to loopback.

## Status
**Implemented, uncommitted** (2026-12-13). `server/securityHeaders.ts` (baseline on every response; enforced strict CSP on `/discover`, `/blog/*`, `/share/*`; SPA CSP report-only plus an enforced `frame-ancestors 'none'`; HSTS only for an https app origin; a route's own CSP is kept). `lib/clientIp.ts` (`TRUST_PROXY=none|cloudflare|<n>`, socket address by default, set by `server/index.ts` via `server.requestIP`). `lib/rateLimit.ts` (10,000-key cap, expired-first eviction, long keys hashed). `server/requestGuards.ts` (per-route body caps incl. chunked bodies; cookie-auth cross-origin writes refused with `403 cross-origin-request`). Trailing-slash redirect collapses leading slashes. `lib/appUrl.ts` ignores `X-Forwarded-Host` unless a proxy is trusted; the `Secure` cookie attribute follows the request when https via a trusted proxy. 30 tests in `server/httpHardening.test.ts`.

**Before deploying:** set `TRUST_PROXY=cloudflare` on the live server (and keep the app reachable only through the tunnel). Without it every visitor shares one rate-limit bucket (the socket is `cloudflared`), so the 30/min salt limit and 10/hour register limit become global.

Deviations:
- The SPA CSP is **not enforced** and no `report-uri` sink was added; only the login shell was loaded with it (no violation). The signed-in editor, vault unlock and attachment display still need a measured run before enforcing, as the plan says.
- Requests with neither `Origin` nor `Sec-Fetch-Site` are allowed (curl, the Gherkin recipes, scripts); a browser always sends one on these methods, so this does not weaken the CSRF check.
- Cookie *names* still follow `NEXTAUTH_URL` (they must not change between requests); only the `Secure` attribute follows the request.
- A request with no explicit app URL and no trusted proxy still falls back to the request's own URL (needed for local dev); it no longer reads `X-Forwarded-Host`.
- `bun run setup` asks for `TRUST_PROXY` (step 9 of 10, added after this phase); it is also documented in `docs/setup-cloudflair-tunnel.md` (Step 8b) and AGENTS.md.
