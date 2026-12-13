# Phase 0 — Verify & test harness

**Goal:** turn each audit finding from "an agent read the code" into a failing test on current `master`, and find out whether the live server has already been affected. No fixes in this phase.

## Tasks
1. **Test helper** `lib/testing/securityHarness.ts` (test-only, imported from `*.test.ts`): makes a temp `ORGANIZER_DIR` with two approved users (`alice`, `mallory`), a session cookie for each (reusing what `server/app.test.ts` does), and `createApp()` so tests call `app.fetch(new Request(...))`. A canary file outside either vault (`<root>/.canary`) that tests assert is never read, changed or deleted.
2. **One failing test per finding**, tagged with the ID, each describing the exploit in a comment (not how to weaponise it beyond what the test needs):
   - S-01: recycle restore/purge/read/replace and media delete/replace with a traversing name; `PUT /api/files` of a hidden path.
   - S-02: markdown with a mermaid block containing markup comes out inert.
   - S-03: `/api/blog/media` serves only allowlisted types with `nosniff`.
   - S-04/S-05/S-07: headers present; the rate limiter ignores a spoofed `X-Forwarded-For` by default; `GET //evil.example/` is not redirected off-site.
   - S-06: `resolveMediaUrls` on 40,000 `[` finishes under a time budget.
   - S-08–S-10: lockout, enumeration, registration, assertion `exp` cap, `POST /api/keys` with a key.
   - D-01–D-03: fuse bytes (parse the packaged exe), spawn arguments of the system terminal launcher, headers on proxied responses.
3. Mark tests that are expected to fail with `test.failing` (bun) so `bun test` stays green on `master` and each fix flips its test to a normal `test` in the same commit.
4. **Exposure assessment (read-only) of the live server:** write `scripts/audit-vault-metadata.ts` that, given an `ORGANIZER_DIR`, lists every `.recycle/.recycle.json` and `.media.json` entry whose file name contains a path separator, `..` or an absolute path, and every hidden file a user wrote that is not on the server's own list. It prints counts and paths only. The owner runs it against the live vault.
5. Check the live audit logs (`.audit.json`, per user) for `files` writes whose path starts with `.recycle/` or is `.media.json` made by any user other than the owner.
6. Write the result into this file's Status section: exploited / not exploited / cannot tell, and whether `NEXTAUTH_SECRET`, `SERVER_VAULT_KEY` and any API key need rotating.

## Acceptance
- Every finding S-01…S-10 and D-01…D-03 has a `test.failing` that demonstrates it, or a note explaining why it cannot be tested (and what was done instead).
- `bun test` is green; `bun run typecheck` is clean.
- The exposure assessment has been run by the owner and recorded.

## Rollback
Test and script files only; delete them.

## Open questions
- Is anyone other than the owner registered on the live server? If not, S-01's practical exposure is much smaller, but it is still fixed before the repo goes public.

## Status
**Partly done** (2026-12-13). Done:
- `lib/testing/securityHarness.ts`: temp organizer, `alice`/`mallory` with real session cookies, in-process `createApp()`, canary file at the organizer root.
- Tests written **red first** (each was run against the unfixed code and failed: the canary was destroyed, hidden files were writable, `[`×100,000 took 7 s and `![`×100,000 took 26 s) and now pass, instead of staying as `test.failing`: `lib/vaultConfinement.test.ts` (S-01), `lib/publicContentSafety.test.ts` (S-02, S-03, S-06, S-11 `style`), `server/httpHardening.test.ts` (S-04, S-05, S-07, S-11).
- `scripts/audit-vault-metadata.ts` (`bun run audit:vault`): read-only; lists recycle/media names that escape, unknown hidden files, hidden-path writes and `rejected-path` entries in each vault's activity log. Exit 1 on findings.

Not done here:
- S-08–S-10 and D-01–D-03 tests belong with Phases 4 and 5.
- **Owner:** run `bun run audit:vault --dir <live ORGANIZER_DIR>` and record the result below (exploited / not exploited / cannot tell, and whether `NEXTAUTH_SECRET`, `SERVER_VAULT_KEY` or API keys need rotating). Also answer the open question: is anyone besides the owner registered on the live server?

Live exposure result: _pending_.
