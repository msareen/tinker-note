# Phase 7 — Public-repo readiness (P-01)

**Goal:** make the repository safe and sensible to publish, and switch the GitHub settings that only exist once it is public.

## Tasks
1. **License.** Add `LICENSE` (the package files already say ISC; confirm that is the intent, since SignPath Foundation requires an OSI-approved license) and align `license` in `package.json`, `cli/package.json`, `desktop/package.json`. Add `repository`, `homepage`, `bugs` and `author` to `cli/package.json` (it is published to npm). Check that no employer policy or IP agreement restricts publishing this code; that is the owner's call and cannot be settled from the repo.
2. **Tracked-file cleanup** (a normal commit; history is Phase 7 task 5):
   - `cli/test-live.ts:218`: read the expected email from config or env instead of a hard-coded address.
   - `docs/setup-cloudflair-tunnel.md`: replace the tunnel UUID and the Pi's login name with placeholders.
   - `feature/offline-sync-proposal.md`: drop the real home-server hostname.
   - `docs/app-configuration.md`: replace the share-token-shaped UUID with an obvious placeholder (and unshare it if it was ever real).
   - `e2ee-tests/README.md` and AGENTS.md: the local dev vault password is a throwaway; move it out of tracked docs into an untracked file and make the tests read it from `.env`-style config, **or** confirm the vault under `.dev-notes/` holds no real notes and change its password. Remove the a developer-named folder name from `e2ee-tests/stagehand/lib/server.ts`.
   - Decide on the personal branding in `public/customization-config.json` (`blogSubtitle`, Telegram bot) and `Copyright` lines: keep, or make generic.
3. **`.gitignore`.** Add `.env`, `.env.*` (with `!.env.example`), `*.key`, `*.pfx`, `*.p12`, `cert.pem`, `.vault.json`, `.users.json`, `.auth.json`, `.api-keys.json`, `*.bak`, `*.log`, `.cloudflared/`, `.claude/settings.local.json`. (`bun.lock` comes off the list in Phase 6.)
4. **Community files.** `SECURITY.md` (how to report, supported versions: latest app/CLI/desktop; no bounty), `CONTRIBUTING.md` (tests, the "no secrets / throwaway servers only" rule), a PR template, `CODEOWNERS` for `.github/`, `desktop/electron-builder.yml`, `server/gate.ts`, `lib/crypto/`.
5. **History decision (H11).** Commit metadata carries the personal address on every commit and an employer address on 21. Options, owner's choice:
   - **Leave it** (names and emails of committers are normal in open source; the employer address is the sensitive one).
   - **Mailmap rewrite** with `git filter-repo --mailmap` to a GitHub noreply address (all hashes change; five tags and the GitHub releases' tag targets must be recreated; open PRs closed; the `desktop-v1.0.0` release assets stay but the tag moves).
   - **Fresh repository** with a squashed first commit (loses history and PR links).
   If a rewrite is chosen: do it after every other phase has merged; `git gc --prune=now`; recreate `app-v*`, `cli-v*`, `desktop-v*` tags; verify the published npm CLI is unaffected (it is a tarball, not tied to hashes); and check the update feed still resolves.
6. **Final scans before the switch:** `gitleaks detect` and `trufflehog git file://.` (install first) over the final history; record the output; `git ls-files | xargs` search for the owner's emails, the Pi's login name, the tunnel UUID and the dev vault password.
7. **GitHub settings, right after the switch** (several are unavailable on a private repo, so they cannot be prepared earlier):
   - Branch protection / ruleset on `master`: PRs required, status checks, no force-push, linear history.
   - Tag ruleset for `desktop-v*`, `app-v*`, `cli-v*`: only the owner can create or delete.
   - Settings → Actions: require approval for all outside collaborators; read-only default `GITHUB_TOKEN` (already so).
   - Security: private vulnerability reporting, secret scanning with push protection, Dependabot alerts and security updates, code scanning (CodeQL) for JS/TS.
   - Delete stale workflow artifacts and any old draft releases.
8. **README.** A public-facing README: what it is, security model summary (E2EE, what the server can and cannot see), install, links to `SECURITY.md`, the three components and their release channels, and the unsigned-installer notice until SignPath is set up.

## Go-public checklist (all must be true)
- [ ] Phases 0–3 and 6 merged and released (`app-v1.0.1` deployed; `desktop-v1.0.1` if Phase 5 is done)
- [ ] Live-server exposure assessment from Phase 0 recorded; any needed rotation done
- [ ] `LICENSE` present; tracked-file cleanup merged
- [ ] Final secret scans clean
- [ ] History decision made and, if chosen, executed
- [ ] `SECURITY.md` and community files merged
- [ ] GitHub settings above ready to apply immediately after the switch

## Rollback
Making a repo private again does not un-publish what was cloned; this is why the checklist runs before the switch, not after.

## Open questions
- Employer policy on publishing (owner to confirm).
- Which history option (leave / mailmap / fresh).

## Status
**Repository work done, uncommitted** (2026-12-13). What only the owner can do is listed last; nothing outward-facing (push, tag, visibility, GitHub settings, history rewrite) has been done.

Done:
1. **License**: `LICENSE` (ISC, "Copyright (c) 2026 Manasvi Sareen"); all three `package.json` already said ISC. `cli/package.json` gained `author`, `repository` (with `directory: cli`), `homepage`, `bugs` (takes effect at the next CLI publish; no version bump here). SignPath Foundation needs an OSI license; ISC is one.
2. **Tracked-file cleanup**: `cli/test-live.ts` no longer hard-codes an address (it asserts `whoami` names *an* account); the tunnel UUID is the all-zero placeholder and `pi-admin` is `pi` in `docs/setup-cloudflair-tunnel.md`; the home-server hostname is gone from `feature/offline-sync-proposal.md`; the share-token and media UUIDs in `docs/app-configuration.md` are obvious placeholders; the dev vault password and the developer-named vault folder are out of `e2ee-tests/README.md` (the password now lives in the git-ignored `e2ee-tests/local-dev-vault.md`, which I created locally so the local workflow keeps working; AGENTS.md, the setup skill and the auto-memory note point there); `e2ee-tests/stagehand/lib/server.ts` guards on `.dev-notes` only. **Branding left as is** (`blogSubtitle: "by Manasvi Sareen"`, the Telegram bot name, `Copyright © Manasvi Sareen` in `desktop/electron-builder.yml`): the copyright holder has to be someone, and the customization file is the documented place a fork changes it. Make it generic if you prefer.
3. **`.gitignore`**: `.env`, `.env.*` (not `.env.example`), `*.key`, `*.pfx`, `*.p12`, `cert.pem`, `.vault.json`, `.users.json`, `.auth.json`, `.api-keys.json`, `.password-resets.json`, `*.bak`, `*.log`, `.cloudflared/`, `.claude/settings.local.json`, the local vault note. No tracked file matches any of them.
4. **Community files**: `SECURITY.md` (private reporting, latest-only support, no bounty, what the model does and does not hide), `CONTRIBUTING.md` (tests, the no-secrets and throwaway-vault rules), `.github/PULL_REQUEST_TEMPLATE.md`, `.github/CODEOWNERS` (`.github/`, `electron-builder*.yml`, `server/gate.ts`, `securityHeaders`, `requestGuards`, `lib/crypto/`, `fileSystem`, `apiAuth`, `apiKeyAuth`).
8. **README**: new "Security model in short" and "Three components, three release channels" sections with the unsigned-installer notice, links to `SECURITY.md`/`CONTRIBUTING.md`/`LICENSE`.
6. **Scans (partial)**: `gitleaks` and `trufflehog` are not installed here, so I did not run them. Instead a `git grep` over **every commit** (all refs) for private-key headers, Google/Gemini, GitHub, npm, Slack, AWS, Stripe and OpenAI key shapes, `tnk_` tokens and `NEXTAUTH_SECRET=`/`SERVER_VAULT_KEY=`/… assignments found **nothing real** (only `FAKE…` test strings, `your_…_here` and `test-secret-…` placeholders). No `.env`, key, certificate, or `.users/.auth/.vault.json` was ever committed (only `.env.example`). Still to run before the switch: `gitleaks detect` and `trufflehog git file://.` on the final history.

What is still **in git history** (HEAD is clean of all of these; only a rewrite or a fresh repository removes them): the personal gmail address (`cli/test-live.ts`, `docs/user-configuration.md`), the tunnel UUID and the Pi login name, the home-server hostname, the dev vault password (a throwaway for a local test vault), the developer-named vault folder. Commit metadata: 184 commits by the personal address, 21 by the employer address.

**Owner's decisions and actions (not mine to take):**
- **Employer policy**: confirm that nothing restricts publishing this code, especially as 21 commits carry an employer email.
- **History (H11)**. My recommendation: **mailmap rewrite** of just the 21 employer-address commits to the personal or a GitHub noreply address, *and* remove the strings listed above in the same pass (`git filter-repo --mailmap … --replace-text …`), done on a fresh mirror clone after everything else has merged. Rationale: the employer address is the only item that can embarrass a third party; the rest are low-value. The cost is real: every commit hash changes, so the five existing tags and the release links must be recreated, open PRs closed, and the `latest.yml` update feed re-checked (the published npm CLI is a tarball and is unaffected). The alternatives are *leave it* (accept the names in metadata and the strings above) or a *fresh repository* (loses history). I did not touch history.
- **Order**: release `app-v1.0.1` (Phases 1-3) to the live server first, because S-01 exists in every released version; this repository's `feature/security-hardening/` documents those flaws, so publishing the repo before the fix is deployed would advertise them.
- **Right after the switch** (these settings do not exist on a private repo; commands are untested, check them in the UI): branch ruleset on `master` (PRs, required checks, linear history, no force-push, code-owner review); tag ruleset for `desktop-v*`, `app-v*`, `cli-v*` (owner only); Settings → Actions → approval for outside collaborators; private vulnerability reporting, secret scanning with push protection, Dependabot alerts and security updates, CodeQL for JS/TS; the `release` environment with yourself as required reviewer (the workflow already refers to it); delete stale workflow artifacts and old draft releases.

Go-public checklist, as of now:
- [ ] Phases 0-3 and 6 merged and released (`app-v1.0.1` deployed; `desktop-v1.0.1` for Phase 5): **not yet**, nothing is pushed
- [ ] Live-server exposure check from Phase 0 (`bun run audit:vault` on the live vault) recorded and any rotation done: **owner**
- [x] `LICENSE` present; tracked-file cleanup done (uncommitted)
- [ ] Final secret scans clean: manual history scan clean; `gitleaks`/`trufflehog` still to run
- [ ] History decision made and executed: **owner**
- [x] `SECURITY.md` and community files written (uncommitted)
- [ ] GitHub settings ready to apply right after the switch: listed above
