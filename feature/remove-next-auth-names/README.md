# remove-next-auth-names

Retire the names tinker-note still carries from `next-auth@4`: the cookie names, the session key derivation label, the `NEXTAUTH_*` environment variables and the `NextRequest`/`NextResponse` shims. Next.js and `next-auth` themselves were removed in `app-v1.0.0` (`feature/react-migration/`); these names were kept on purpose so nobody was signed out and no deployment had to change its config. This feature removes them without breaking either promise.

> Status tracker. `design.md` holds the inventory, decisions, phases, tests and rollback. Check the table below before trusting any other file.

## Why

- Contributors read `next-auth` and `NEXTAUTH_SECRET` and look for a dependency that isn't there.
- The secret is read in three places with two different rules (`lib/auth.ts` accepts `AUTH_SECRET`, `lib/recoverChallenge.ts` and `server/api/auth/salt/route.ts` don't), so a server set up with `AUTH_SECRET` alone signs people in but fails password recovery and the salt decoy. This is a real bug, fixed in phase 1.
- Whether cookies get the `__Secure-`/`__Host-` prefix depends on `NEXTAUTH_URL` alone, while `lib/appUrl.ts` prefers `APP_URL`. A server with `APP_URL=https://…` and no `NEXTAUTH_URL` gets unprefixed cookies.

## Phases

| Phase | What | Breaks anything? | Status |
|---|---|---|---|
| 1 | One secret/URL reader; new env names with the old ones as fallbacks; fix the two bugs above | No | Not started |
| 2 | Write the new session cookies **and** the legacy one; read either | No (rollback-safe) | Not started |
| 3 | Stop writing the legacy cookies; clear them on sight | No for users; rollback to a pre-phase-2 server signs people out | Not started |
| 4 | Stop reading the legacy cookies (≥ 30 days after phase 3 shipped) | Anyone idle 30+ days was already signed out | Not started |
| 5 | Rename the `NextRequest`/`NextResponse` shims (mechanical, 59 files) | No | Not started |
| 6 | Docs, setup wizard, scripts, tests; deprecation warning for `NEXTAUTH_*` | No | Not started |

Phases 1, 5 and 6 are independent of the cookie phases and can land in any order.

## Out of scope

- The `/api/auth/*` route paths and their wire shapes (`csrf`, `session`, `providers`, `callback/credentials`, `signin/google`, `callback/google`, `signout`). They follow next-auth's layout but aren't named after it; changing them breaks the desktop proxy, the API tests and the Gherkin recipes for no gain.
- Changing the secret's **value**. It keys sessions, recovery challenges and decoy salts; it must stay the same through every phase.
- `feature/react-migration/` and `docs/performance-report.md`. They are history and describe the Next.js app as it was.
