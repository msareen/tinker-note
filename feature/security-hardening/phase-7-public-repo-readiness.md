# Phase 7 — Public-repo readiness (P-01)

**Goal:** make the repository safe and sensible to publish, and switch the GitHub settings that only exist once it is public.

## Tasks
1. **License.** Add `LICENSE` (the package files already say ISC; confirm that is the intent, since SignPath Foundation requires an OSI-approved license) and align `license` in `package.json`, `cli/package.json`, `desktop/package.json`. Add `repository`, `homepage`, `bugs` and `author` to `cli/package.json` (it is published to npm). Check that no employer policy or IP agreement restricts publishing this code; that is the owner's call and cannot be settled from the repo.
2. **Tracked-file cleanup** (a normal commit; history is Phase 7 task 5):
   - `cli/test-live.ts:218`: read the expected email from config or env instead of a hard-coded address.
   - `docs/setup-cloudflair-tunnel.md`: replace the tunnel UUID and `pi-admin` with placeholders.
   - `feature/offline-sync-proposal.md`: drop the real home-server hostname.
   - `docs/app-configuration.md`: replace the share-token-shaped UUID with an obvious placeholder (and unshare it if it was ever real).
   - `e2ee-tests/README.md` and AGENTS.md: the local dev vault password is a throwaway; move it out of tracked docs into an untracked file and make the tests read it from `.env`-style config, **or** confirm the vault under `.dev-notes/` holds no real notes and change its password. Remove the `manasvi-live` folder name from `e2ee-tests/stagehand/lib/server.ts`.
   - Decide on the personal branding in `public/customization-config.json` (`blogSubtitle`, Telegram bot) and `Copyright` lines: keep, or make generic.
3. **`.gitignore`.** Add `.env`, `.env.*` (with `!.env.example`), `*.key`, `*.pfx`, `*.p12`, `cert.pem`, `.vault.json`, `.users.json`, `.auth.json`, `.api-keys.json`, `*.bak`, `*.log`, `.cloudflared/`, `.claude/settings.local.json`. (`bun.lock` comes off the list in Phase 6.)
4. **Community files.** `SECURITY.md` (how to report, supported versions: latest app/CLI/desktop; no bounty), `CONTRIBUTING.md` (tests, the "no secrets / throwaway servers only" rule), a PR template, `CODEOWNERS` for `.github/`, `desktop/electron-builder.yml`, `server/gate.ts`, `lib/crypto/`.
5. **History decision (H11).** Commit metadata carries the personal address on every commit and an employer address on 21. Options, owner's choice:
   - **Leave it** (names and emails of committers are normal in open source; the employer address is the sensitive one).
   - **Mailmap rewrite** with `git filter-repo --mailmap` to a GitHub noreply address (all hashes change; five tags and the GitHub releases' tag targets must be recreated; open PRs closed; the `desktop-v1.0.0` release assets stay but the tag moves).
   - **Fresh repository** with a squashed first commit (loses history and PR links).
   If a rewrite is chosen: do it after every other phase has merged; `git gc --prune=now`; recreate `app-v*`, `cli-v*`, `desktop-v*` tags; verify the published npm CLI is unaffected (it is a tarball, not tied to hashes); and check the update feed still resolves.
6. **Final scans before the switch:** `gitleaks detect` and `trufflehog git file://.` (install first) over the final history; record the output; `git ls-files | xargs` search for the owner's emails, `pi-admin`, the tunnel UUID and the dev vault password.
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
Not started.
