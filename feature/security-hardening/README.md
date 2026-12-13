# security-hardening

Fix what the pre-publication security audit (2026-12-13) found, in phases, before the repository is made public.

> Status tracker. `design.md` holds the threat model, principles and decisions; each phase file holds scope, tasks, tests, acceptance and rollback. Check the table below for current status before trusting a single file.

## Why

The repo is going open source (and later gets SignPath signing). Six read-only audits ran in parallel: secrets in history, personal data, dependencies, the server, the Electron app, and CI/release. **No real secret was found in the tree or in history, and the shipped runtime has no known dependency advisory.** The code review did find two serious bugs that need no new access beyond an approved account, and a cluster of hardening gaps. A public repo makes every one of them easier to find, so the serious ones ship as a patch release first.

All findings come from reading code. Where an exploit was demonstrated (a unit-level proof of concept), the finding says so. Phase 0 re-verifies every item before anything is fixed.

## Findings

IDs are used in the phase files, commit messages and tests (`S-01`, …).

| ID | Severity | Finding | Phase |
|---|---|---|---|
| S-01 | **Critical** | A signed-in user can read, overwrite or delete files outside their vault: user-writable `.recycle/.recycle.json` and `.media.json` hold file names the server joins into paths without a check (`lib/recycle.ts`, `lib/media.ts`), and `/api/files` lets a user write any hidden file | 1 |
| S-02 | **High** | Stored XSS on public pages: `lib/markdown.ts` un-escapes mermaid blocks *after* DOMPurify | 2 |
| S-03 | **High** | Public media route serves the stored, user-controlled `Content-Type` (SVG with script, or forged `text/html`) on the app origin | 2 |
| S-04 | Medium | No security headers (CSP, `nosniff`, `frame-ancestors`, HSTS, Referrer-Policy) anywhere | 3 |
| S-05 | Medium | Rate limits trust the first `X-Forwarded-For`; bucket map is unbounded; unauthenticated routes accept bodies up to 512 MB | 3 |
| S-06 | Medium | Regex DoS in `resolveMediaUrls` on published/shared pages (uncached, no size cap) | 2 |
| S-07 | Low | Open redirect for signed-in users via `//host/` trailing-slash 308 | 3 |
| S-08 | Low | Login lockout can lock a known user out; timing reveals which emails have accounts | 4 |
| S-09 | Low | Password registration does not verify the email; 409 enumerates accounts | 4 |
| S-10 | Low | API-key assertions: no replay protection or `exp` cap; an ordinary key can mint new keys and change the password proof | 4 |
| S-11 | Low | Stateless 30-day sessions with no revocation; `style` allowed through DOMPurify; `X-Forwarded-Host` fallback for the app origin; `Secure` cookie only if `NEXTAUTH_URL` is https | 3, 4 |
| D-01 | Medium | Electron fuses are not set (README claims they are): `RunAsNode` on, ASAR integrity off, cookie encryption off | 5 |
| D-02 | Medium | Windows "Open in System Terminal" spawns bare `cmd.exe`/`wt.exe`/`powershell.exe` with the notes folder as cwd (planted-binary risk) | 5 |
| D-03 | Low | Proxied `/api` responses carry no CSP/`nosniff`; DevTools stays in packaged builds; page script can change `serverUrl`; Local `rename`/`update` not limited to note types; Local terminal needs no consent | 5 |
| C-01 | High | No lockfile committed: release installers build from whatever versions resolve that day, with install scripts on | 6 |
| C-02 | Medium | `desktop.yml`: workflow-wide `contents: write`, actions pinned by tag not SHA, tag need not be on `master`, no protected release environment | 6 |
| C-03 | Medium | Unsigned installers + updater that trusts only the hash in the same release | 6 (mitigation), SignPath (fix) |
| C-04 | Low | `tar` (build-time, via electron-builder) has open advisories; no upstream fix yet | 6 |
| P-01 | Medium | Employer and personal emails in commit metadata; personal gmail in `cli/test-live.ts`; tunnel ID and the Pi's login name in docs; no `LICENSE`; `.gitignore` gaps | 7 |

## Phases

| # | Phase | Outcome | Status |
|---|---|---|---|
| 0 | [Verify & test harness](phase-0-verify-and-harness.md) | Every finding reproduced as a failing test on a throwaway vault; exposure of the live server assessed | **partly done**: harness + tests for S-01–S-07, S-11; detection script written; live-server check is the owner's (see the phase file) |
| 1 | [Vault file confinement](phase-1-vault-file-confinement.md) | S-01 closed; exploit tests green; detection script run against the live vault | **committed** (e5892c7); run `bun run audit:vault` on the live vault |
| 2 | [Public content safety](phase-2-public-content-safety.md) | S-02, S-03, S-06 closed; public pages cannot run script from note content | **committed** (e5892c7) |
| 3 | [HTTP hardening](phase-3-http-hardening.md) | Security headers, trusted client IP, body limits, redirect fix (S-04, S-05, S-07, S-11 part) | **committed** (e5892c7); SPA CSP still report-only; set `TRUST_PROXY=cloudflare` on the live server before deploying |
| 4 | [Accounts & credentials](phase-4-accounts-and-credentials.md) | S-08, S-09, S-10 and the rest of S-11 | **committed** (bd8afc9) |
| 5 | [Desktop hardening](phase-5-desktop-hardening.md) | D-01, D-02, D-03 | **committed** (9a0cc3f); not yet release-tested |
| 6 | [Supply chain & CI](phase-6-supply-chain-and-ci.md) | C-01, C-02, C-04; C-03 mitigated and documented | implemented, uncommitted; the workflow needs a first real run (see the phase file) |
| 7 | [Public-repo readiness](phase-7-public-repo-readiness.md) | Privacy cleanup, `LICENSE`, `.gitignore`, history decision, GitHub settings, go-public checklist | repository work done, uncommitted; history decision, scans with gitleaks/trufflehog and the GitHub settings are the owner's (see the phase file) |

## Release plan

- **Before the repo goes public:** Phases 0–3 and 6, plus the `.gitignore`/`LICENSE`/docs part of Phase 7. Phases 1–3 ship together as an **app patch release** (`app-v1.0.1`), deployed to the live server first, since S-01 exists in every released version (`app-v1.0.0` and earlier).
- **Desktop patch** (`desktop-v1.0.1`): Phase 5, and Phase 6's lockfile and pins. Changes the fuses, so it is installed manually once (see Phase 5).
- **CLI:** none of these touch `cli/` or `connected-lib/`; only S-10's server side affects what the CLI sends, and it must not break `tnk_` keys already issued (Phase 4).
- Phase 4 can follow the public switch; it is hardening, not an open hole.
- Phase 7's history rewrite, if chosen, happens **before** the switch and after every other phase has merged, because it changes every commit hash and invalidates tags.

## Ground rules for every phase

1. **Test first.** Each finding gets a test that fails on current `master` and passes after the fix. No fix without one.
2. **Throwaway servers only.** Never point a test at the live vault (see AGENTS.md).
3. **No behaviour change for valid use.** Existing vaults, API keys, envelopes, share links and blog posts keep working; anything that must break is called out in the phase file.
4. **One PR per phase** (Phase 1–3 may be one release), each with the audit IDs in the title. The owner merges.
5. Update the table above when a phase lands, not before.
