# remove-next-auth-names: design

## Inventory (2026-12-20)

### Cookies (`lib/auth.ts`, `server/auth.ts`)

| Today | Lifetime | Prefix under https | New name |
|---|---|---|---|
| `next-auth.session-token` (chunked `.0`, `.1`, … when large) | 30 days (`SESSION_MAX_AGE_SECONDS`) | `__Secure-` | `tn.session` |
| `next-auth.csrf-token` | session | `__Host-` | `tn.csrf` |
| `next-auth.callback-url` | session | `__Secure-` | `tn.callback-url` |
| `next-auth.state` | 15 min | `__Secure-` | `tn.oauth-state` |
| `next-auth.pkce.code_verifier` | 15 min | `__Secure-` | `tn.oauth-pkce` |

Consumers outside the server: `desktop/src/main/logger.ts` redacts `session-token=` (its regex must cover the new name before phase 2 ships, or desktop logs leak the new cookie), `desktop/src/main/desktop.test.ts` (cookie jar tests use the literal name), `e2ee-tests/api-tests/{session,contract}.ts`, `e2ee-tests/stagehand/lib/accounts.ts`, Gherkin 13 ("forged session" minted with `next-auth/jwt`). The CLI and MCP never use cookies (bearer only). The desktop cookie jar stores names opaquely.

### Session key derivation (`lib/auth.ts#encryptionKey`)

`HKDF-SHA256(secret, salt "", info "NextAuth.js Generated Encryption Key", 32)`. The label is invisible to users, but it's next-auth's. Because phase 2 already tells a new cookie from a legacy one by name, the new cookie can use a new label (`tinker-note session v1`) at no extra cost: legacy name → legacy label, new name → new label. The fixture test (`lib/auth.test.ts`, `lib/__fixtures__/legacy-next-auth-session.txt`) keeps proving the legacy path until phase 4 removes it.

### Environment variables

| Today | New | Notes |
|---|---|---|
| `NEXTAUTH_SECRET` | `AUTH_SECRET` | Read in `lib/auth.ts` (`NEXTAUTH_SECRET ?? AUTH_SECRET`), `lib/recoverChallenge.ts` and `server/api/auth/salt/route.ts` (`NEXTAUTH_SECRET` only). |
| `NEXTAUTH_URL` | `APP_URL` | `APP_URL` already exists and wins in `lib/appUrl.ts`; `lib/auth.ts` reads only `NEXTAUTH_URL` (`useSecureCookies`, line ~221). |

Also named in: `scripts/setup-env.js`, `scripts/reset-password.ts`, `scripts/audit-vault-metadata.ts`, `scripts/setup-{cloudflare-tunnel,funnel}.sh`, `README.md`, `AGENTS.md`, `code-structure.md`, `docs/*`, `.agents/skills/tinker-note-setup/SKILL.md`, `desktop/README.md`, `e2ee-tests/**`, and about a dozen test files that set them.

### Code names

`lib/http.ts` exports `NextRequest` (a `Request` with `nextUrl`) and `NextResponse` (`json()`/`redirect()` statics; `requireAuth` callers rely on `instanceof NextResponse`). 59 files under `server/` and `lib/` import them.

## Decisions

- **D1. Dual names, then one.** Every rename passes through a period where both names work, so no step needs everyone to act at once.
- **D2. Rollback-safe first step.** Phase 2 writes both session cookies, so going back to the previous server keeps everyone signed in. Only phase 3 (stop writing legacy) gives up that rollback, and it is a separate release.
- **D3. Env fallback stays for a long time.** Reading `NEXTAUTH_SECRET` when `AUTH_SECRET` is unset costs nothing; it stays at least two app minor releases after phase 6 and is removed only with a release note. Deployments (pm2 env, `setx`, shell profiles written by `bun run setup`) are outside our reach.
- **D4. Conflicting values refuse to start.** If `AUTH_SECRET` and `NEXTAUTH_SECRET` are both set and differ, the server exits with a clear message instead of picking one: the wrong one signs everyone out and breaks recovery challenges in flight. Same for `APP_URL` vs `NEXTAUTH_URL` (compare after trimming trailing slashes).
- **D5. One reader each.** `authSecret()` and a new `appBaseUrl()` (in `lib/auth.ts` or a small `lib/serverEnv.ts`) are the only places that touch these variables; the three secret readers and `useSecureCookies` call them.

## Phases

### Phase 1: one reader, new env names, the two bugs

1. `authSecret()`: `AUTH_SECRET ?? NEXTAUTH_SECRET`, with D4's conflict check. Error text names `AUTH_SECRET`.
2. `lib/recoverChallenge.ts` and `server/api/auth/salt/route.ts` call `authSecret()` instead of reading `process.env.NEXTAUTH_SECRET`.
3. `appBaseUrl()`: `APP_URL ?? NEXTAUTH_URL`, with D4's check. `useSecureCookies()`, `lib/auth.ts` (~221) and `lib/appUrl.ts` use it.
4. `server/index.ts` validates both at startup (fail fast instead of on the first sign-in).

Tests: only `AUTH_SECRET` set → sign-in, recovery challenge and salt decoy all work (today recovery and the decoy throw); only `NEXTAUTH_SECRET` set → unchanged; both equal → fine; both different → startup error; `APP_URL=https://…` alone → `__Secure-` cookie names.

### Phase 2: write both session cookies, read either

1. `sessionCookieName()` → the new name; `legacySessionCookieName()` keeps the old one. `encryptionKey(label)` takes the label.
2. Issuing a session (`sessionCookiesFor`, `reissueSessionCookies`) sets the new cookie (new label) **and** the legacy cookie (legacy label), both chunk-aware.
3. Reading (`sessionTokenFromCookies`, `decodeCurrentSessionToken`): new cookie first; else legacy. The session epoch check applies to both.
4. Sign-out and sign-out-all clear both sets, every chunk.
5. CSRF, callback-url, OAuth state and PKCE: write the new names, accept either name on the way back (they live 15 minutes or less, so the overlap only covers sign-ins in progress during the deploy).
6. Desktop: widen the logger redaction to the new names (`tn\.session=`, `tn\.csrf=`); update `desktop.test.ts`.

Tests: a legacy-only cookie (the existing fixture) still authenticates; a new-only cookie authenticates; with both present the new one wins; a new cookie decoded under the legacy label fails (labels really differ); sign-out leaves no session cookie of either name; a cookie large enough to chunk round-trips under both names; `e2ee-tests/api-tests` contract diff is empty.

Rollback: the previous server reads the legacy cookie, which phase 2 still writes. Nobody is signed out.

### Phase 3: stop writing legacy cookies

1. Issue only the new cookies.
2. A request that authenticates with a legacy cookie gets a new cookie and `Max-Age=0` for every legacy chunk (a silent upgrade on first visit).

Rollback: going back to a pre-phase-2 server signs out anyone already upgraded. Going back to phase 2 is fine.

### Phase 4: stop reading legacy cookies

Ship no sooner than 30 days (the session lifetime) after phase 3 reached production. Remove the legacy name, the legacy label, `lib/__fixtures__/legacy-next-auth-session.txt` and its test; drop the legacy-name fallbacks for the short-lived cookies.

### Phase 5: rename the HTTP shims

`NextRequest` → `ApiRequest`, `NextResponse` → `ApiResponse`, `nextUrl` → `parsedUrl` (or plain `new URL(req.url)` at each call site, if it reads better). One mechanical commit: no behaviour change, typecheck and `bun test` must pass unchanged. Update `lib/backend/boundary.test.ts` and any test that names the old exports.

### Phase 6: docs, tooling, warnings

1. `scripts/setup-env.js` writes `AUTH_SECRET`/`APP_URL`; when it finds `NEXTAUTH_*` already set it offers to keep the value under the new name (never generates a new secret over an old one).
2. `scripts/setup-*.sh`, `reset-password.ts`, `audit-vault-metadata.ts`, all docs (including `docs/api-swagger.yaml`, whose auth section still documents a `next-auth` catch-all route and a "NextAuth JWT" scheme), `CONTRIBUTING.md`, the setup wizard's `NEXTAUTH_SECRET` prompt text, `AGENTS.md`, `code-structure.md`, the setup skill, `e2ee-tests/**` (switch the "forged session" recipe to `lib/auth.ts`'s encoder; `next-auth/jwt` is not installed).
3. Startup logs one warning when only `NEXTAUTH_*` is set: rename to `AUTH_SECRET`/`APP_URL`, same values.
4. Release notes for the app version that carries phase 1 and the one that carries phase 4.

## Acceptance

- No `next-auth`, `NextAuth` or `NEXTAUTH` outside `feature/`, release notes and the env fallback in `authSecret()`/`appBaseUrl()` (until D3's removal).
- A user signed in before phase 2 is still signed in after phase 4 provided they visited at least once in the 30 days after phase 3.
- `bun test`, `bun run typecheck`, the API contract diff and `e2ee-tests/web-*.mjs` pass after each phase.
