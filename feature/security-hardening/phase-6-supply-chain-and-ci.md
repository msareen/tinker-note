# Phase 6 — Supply chain & CI (C-01, C-02, C-03 mitigation, C-04)

**Goal:** release builds are reproducible from committed inputs, the release workflow holds the least privilege it needs, and the limits of unsigned updates are stated honestly.

## Tasks
1. **Commit the lockfile (C-01).** Remove `bun.lock` from `.gitignore`, commit it, keep `bun install --frozen-lockfile` in CI (it now actually enforces something), and make the cache key `hashFiles('bun.lock')` meaningful. Pin `electron`, `electron-builder`, `electron-updater` and `node-pty` to exact versions in `desktop/package.json`; Dependabot proposes bumps. Re-run the earlier fresh-clone test (clone, `bun install --frozen-lockfile`, `bun test`, build) and record the result. Note: the CLI is published to npm without a lockfile by design; its dependencies are bundled, so this does not affect it.
2. **Least-privilege workflow (C-02).** In `.github/workflows/desktop.yml` set `permissions: contents: read` at the top, and `contents: write` only on `draft-release`. `draft-release` needs no checkout.
3. **Pin actions by SHA.** `actions/checkout`, `setup-node`, `cache`, `upload-artifact`, `download-artifact` and `oven-sh/setup-bun` to full commit SHAs with the tag in a comment; Dependabot (`github-actions` ecosystem) keeps them current.
4. **Tag check.** The workflow fails unless the tagged commit is an ancestor of `origin/master` (`git merge-base --is-ancestor`), in addition to the existing tag-equals-`desktop/package.json`-version check.
5. **Protected release environment.** `draft-release` runs in an environment `release` with the owner as required reviewer. Combine with a tag ruleset restricting who can create `desktop-v*` (Phase 7).
6. **Dependabot.** `.github/dependabot.yml` for `npm` (root, `cli`, `desktop`) and `github-actions`, weekly, grouped, with `open-pull-requests-limit` small.
7. **`tar` (C-04).** Try a root `overrides` pin to `tar@8` and run `bun run --cwd desktop dist:dir` and the packaged smoke test; keep it only if the build is unchanged, otherwise leave it and re-check each release. Build installers only in CI.
8. **Checksums and attestations (C-03 mitigation).** Keep `SHA256SUMS-*.txt`, add GitHub artifact attestations (`actions/attest-build-provenance`) for the installers so a user can verify an installer came from this workflow. Document in `desktop/README.md` and the release notes that, until SignPath signing exists, updates are authenticated only by TLS, GitHub and the hash in `latest.yml`, and that macOS cannot auto-update unsigned.
9. **Artifact hygiene.** Delete the old workflow artifacts from the manual runs; set a short retention (7 days) on `upload-artifact`.
10. **Docs.** Update the git-release skill and AGENTS.md: the desktop release must carry GitHub's *Latest* badge, app/CLI releases use `--latest=false`, installer names are hyphenated (`Tinker-Note-…`), Linux ships AppImage only, and the workflow now requires the tag on `master`.

## Tests / verification
- Fresh-clone install with `--frozen-lockfile` passes; the lockfile is stable across two installs.
- A manual `workflow_dispatch` run on a branch builds all three platforms with the narrower permissions.
- A tag on a non-`master` commit fails the check job (verify with a throwaway tag on a test branch, then delete it).
- `gh attestation verify` on a built installer succeeds.

## Acceptance
- The workflow's effective token in build jobs is read-only (check the "Set up job" log).
- `bun audit` result recorded; any remaining findings are build-only and listed in the PR.

## Rollback
Revert the workflow commit; keeping the lockfile is harmless to roll back separately.

## Open questions
- Keep the lockfile at the root only, or also one for `cli/` so its dev build is reproducible? Recommendation: the workspace lockfile covers both.

## Status
**Implemented, uncommitted** (2026-12-13). Verified locally (Windows); the workflow itself can only be exercised by a run on GitHub (see "Still to do").

- **Lockfile (C-01)**: `bun.lock` removed from `.gitignore` and ready to commit (2,700 lines; no local paths or tokens in it). `electron` 45.7.0, `electron-builder` 26.18.0, `electron-updater` 6.8.11 pinned exactly (`node-pty` already was). **Fresh-copy test** (tracked + new files, no `node_modules`): `bun install --frozen-lockfile` clean, the lockfile byte-identical afterwards and after a second plain install, `typecheck` clean, `bun run build` ok, `bun test` 1024 pass and 1 fail: a timing budget in my own S-06 test (835 ms vs 750 ms on a cold copy), now 2 s (the quadratic bug it guards took 7 s and 26 s).
- **Workflow (C-02, tasks 2-5, 9)**: top-level `contents: read`; `draft-release` alone has `contents: write` and no checkout; a new `attest` job (`id-token` + `attestations: write`) runs `actions/attest-build-provenance` over the installers before the release is drafted; all six actions pinned by SHA with the tag in a comment; the check job fetches `master` and fails unless `git merge-base --is-ancestor $GITHUB_SHA origin/master` (tag pushes only); `draft-release` runs in environment `release`; installer artifacts have `retention-days: 7`; the draft is created with `--latest`.
- **Dependabot (6)**: `.github/dependabot.yml`: npm for `/`, `/cli`, `/desktop`, and `github-actions`, weekly, grouped, 2-3 PRs max.
- **`tar` (C-04, 7)**: root `overrides: { "tar": "8.1.8" }`. `bun run --cwd desktop dist:dir` and `dist:test` build the same app, the fuse check passes and the packaged smoke test passes. `bun audit` went from **27 (21 high) to 5 (4 moderate, 1 low)**. What remains is build-time only: `esbuild` (dev server on Windows, via vite), `glob` and `minimatch` (via `workbox-build` for the service worker and `@electron/asar` for packaging); none runs in the shipped app or the server. Re-check each release. Installers are built only in CI.
- **Checksums and attestations (C-03, 8)**: `SHA256SUMS-*.txt` kept; attestations added; `desktop/README.md` gained "Verifying a download and updates" saying plainly that, until signing exists, updates rest on TLS, GitHub and `latest.yml`'s hash, and macOS cannot auto-update unsigned.
- **Docs (10)**: `git-release` skill and AGENTS.md updated (Latest badge on the desktop release, `--latest=false` for app/CLI, hyphenated names, AppImage only, tag must be on `master`, environment approval, attestation check).

**Still to do (needs GitHub, so not done from here):** create the `release` environment with the owner as required reviewer (Settings → Environments); run the workflow once with `workflow_dispatch` on a branch and read the "Set up job" log for the read-only token; push a throwaway `desktop-v0.0.0-test` tag from a non-`master` commit to see the master check fail, then delete it; `gh attestation verify` on the first real installer; delete old workflow artifacts (`gh run list` / `gh api -X DELETE repos/…/actions/artifacts/<id>`); a workflow-level change cannot be tested before it is pushed, so treat the first run as the test.
