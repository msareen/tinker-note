# Phase 2 — Auth without next-auth

**Goal:** a framework-free session layer that preserves every observable auth behaviour, plus the gate that `proxy.ts` provides today.

## Scope
`lib/auth.ts`, `lib/apiAuth.ts`, `proxy.ts` → `server/middleware/auth.ts`, `app/api/auth/[...nextauth]`, `login/register/signup/pending` pages' session calls. API-key (Ed25519 bearer) verification (`lib/apiKeyAuth.ts`) is **untouched**.

## Tasks
1. **Spike (1–2 days, time-boxed):** implement session issue/verify with `jose` (HS256/JWE with `NEXTAUTH_SECRET`-derived key) and Google OAuth with `arctic` (PKCE + state). If it exceeds ~400 lines or needs OIDC features beyond Google, switch to `@auth/core` per D3 and re-scope.
2. Endpoints, keeping paths: `GET /api/auth/session`, `POST /api/auth/signin/credentials`, `GET /api/auth/signin/google` + `/callback/google`, `POST /api/auth/signout`, `GET /api/auth/csrf` (kept so any client expecting it still works). Cookie flags, lifetime and `callbackUrl` handling equal today's.
3. Port the callbacks 1:1: `signIn` whitelist via `.users.json` + approval states (`pending`/`approved`), the Credentials `authorize()` using `authProof` + Argon2id hash check + lockout (`failedAttempts`/`lockedUntil`, `withAuthStoreLock`), `jwt` enrichment.
4. `getSession()`/`requireAuth()` rewritten on the new verifier; the **vault-existence + approval gate runs identically** for cookie and bearer paths (`approvedSessionForEmail`).
5. Middleware replaces `proxy.ts` with the same public-route table (copy it verbatim into a data structure with a test per row), same 401-JSON for `/api/*` vs redirect-with-`callbackUrl` (query string preserved) for pages, same Bearer pass-through, `/mcp` pass-through. Because it is no longer edge-limited, it may verify Ed25519 assertions directly, but route-level `requireAuth()` stays (belt and suspenders, per AGENTS.md).
6. Client: a small `useSession()`, `signIn()`, `signOut()` replacing the 13 `next-auth/react` imports; `SessionProvider` equivalent with the same refetch behaviour (focus/interval) the app relies on for approval changes.
7. Session continuity (D3): accept the legacy next-auth v4 JWE cookie on read (reuse the Phase 1 bridge, reimplemented on `jose` so `next-auth` can be removed) and reissue it in the new format. Test with a cookie minted by the `next` target. Only if that proves impractical: a one-time forced re-login with a notice on `/login` and in the release notes.
7b. `NEXTAUTH_SECRET` stays the same value: it also keys recovery challenges (`lib/recoverChallenge.ts`) and decoy salts. Cover both in the regression run.
8. Re-verify: rate limits (`lib/rateLimit.ts`), decoy salt/challenge behaviour, failed proof not counted toward lockout on recovery, `POST /api/auth/server-key` same answer for every email.

## Acceptance
- Gherkin 03 (email/password), 13 (signup/approval/route matrix), 06d (security) `@api` and `@ui` scenarios equal the baseline.
- A matrix test asserts for every (route, method, credential ∈ {none, cookie, valid bearer, bad bearer, remote-mcp key}) the same status as the Phase 0 table.
- Google flow tested with a mocked IdP; real Google tested manually once.

## Regression
Update `e2ee-tests/stagehand/lib/accounts.ts` (forged-session cookie for the new format; keep the next-auth one while `next` is a target) and the NextAuth-specific steps in Gherkin 03/13 (`csrf`, callback shapes). Contract diff for every `/api/auth/*` route.

## Rollback
Dual-run flag `AUTH_IMPL=next|own` until Phase 5; the own layer reads/writes only the same JSON stores.

## Open questions
- Keep `NEXTAUTH_*` names permanently or add `AUTH_*` aliases? (Recommendation: keep, alias later.)
