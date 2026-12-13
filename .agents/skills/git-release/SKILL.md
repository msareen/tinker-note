---
name: git-release
description: >
  Tag and publish a GitHub release for this repo. Use when the user says
  "release", "cut a release", "tag a release", "publish a release", or asks to
  ship a new version of the app, the CLI or the desktop app. This repo holds
  three independently versioned components — the web app/server
  (@msareen/tinker-note), the CLI (@msareen/tinker-note-cli) and the Electron
  desktop app (@msareen/tinker-note-desktop) — so releases are per-component
  with prefixed tags. npm publishing is done by hand by the user; this skill verifies it
  happened and links the published package in the release notes.
metadata:
  author: tinker-note
---

# git-release

Three components live in this repo and are versioned **independently**:

| Component | Package | Manifest | Tag prefix | Published to npm? |
|---|---|---|---|---|
| App | `@msareen/tinker-note` | `package.json` | `app-v` | No — `private: true`, self-hosted via pm2 |
| CLI | `@msareen/tinker-note-cli` | `cli/package.json` | `cli-v` | Yes |
| Desktop | `@msareen/tinker-note-desktop` | `desktop/package.json` | `desktop-v` | No — `private: true`; installers on GitHub Releases (the auto-update feed) |

The MCP server is part of the CLI (`tinkernote mcp`, in `cli/mcp/`), so it ships
under `cli-v` tags. The shared `connected-lib/` folder is bundled into the CLI, so a
change there is a CLI change.

One git history, one tag namespace — so tags are **always prefixed**. Never
create a bare `v1.2.3` tag; it's ambiguous between the components.

## Order of operations

The user publishes to npm **by hand**, and does it **before** the release. So
for a CLI release the sequence is:

1. User: `cd cli && npm publish`
2. Then: this skill tags and creates the GitHub release, linking the published
   package.

Never run `npm publish` yourself. If the CLI version isn't on npm yet, stop and
tell the user to publish first — see the preflight check below.

## Steps

### 1. Establish what's being released

Ask which component if it isn't clear from the request. Both can be released in
one go, but each gets its own tag and its own release.

Read the version from the relevant manifest — never invent one:

```bash
node -p "require('./package.json').version"        # app
node -p "require('./cli/package.json').version"    # cli
node -p "require('./desktop/package.json').version"  # desktop
```

If the version hasn't been bumped for the changes being released, bump it first
and commit that, then release. Semver, pre-1.0 conventions: additive features
and behaviour changes are a **minor** bump; fixes are a **patch**.

### 2. Preflight — all must pass before anything is pushed

```bash
git status --porcelain                    # must be empty
git rev-parse --abbrev-ref HEAD           # normally master
git log origin/master..HEAD --oneline     # must be empty — commit is pushed
git tag -l '<prefix>-v<version>'          # must be empty — tag not taken
```

Typechecks must pass for whatever is being released:

```bash
npx tsc --noEmit                          # app
cd cli && npm run build                   # cli (its build already typechecks with tsc)
bun run --cwd desktop typecheck && bun test desktop   # desktop
```

**Desktop only — the tag builds the installers, so the order differs:**

1. Preflight above, plus `bun run desktop:e2e` and (against a throwaway server) `desktop/e2e/{local,auth,connected,import}.mjs` green. Say which were run; do not claim the ones that were not.
2. Pushing `desktop-vX.Y.Z` triggers `.github/workflows/desktop.yml`: the **tagged commit must be on `master`** (the check job fails otherwise: merge first, then tag), then it builds Windows, macOS and Linux installers, asserts the shipped binary's Electron fuses, smokes each *packaged* app on a separate debugger-enabled test build, attests build provenance, and — once the owner approves the `release` environment — attaches the installers to a **draft** release. It never publishes. Installer names are hyphenated (`Tinker-Note-<version>-<os>-<arch>.<ext>`: GitHub turns a space into a dot and would break `latest*.yml`); Linux ships an AppImage only.
3. **Refuse to publish the draft** until it holds installers for all three platforms (`gh release view desktop-vX.Y.Z --json assets,isDraft`: an `.exe`, a `.dmg` and an `.AppImage`, plus the `latest*.yml` update manifests). If a platform's job failed, stop and report which.
4. Publishing the draft (`gh release edit <tag> --draft=false --latest`) is what makes the auto-updater see it. **The desktop release must carry GitHub's *Latest* badge** (electron-updater reads `releases/latest`), so app and CLI releases are created with `--latest=false` or they would take the badge from it. That is outward-facing: show the user the asset list and the notes and get an explicit go-ahead first.
5. Tell the user if the installers are unsigned (no signing secrets in the run): Windows SmartScreen and macOS Gatekeeper will warn, macOS cannot auto-update, and an update is authenticated only by TLS, GitHub and the hash in `latest.yml`. Mention that a user can check an installer with `gh attestation verify <file> --repo msareen/tinker-note`.

**CLI only — confirm npm publish already happened:**

```bash
npm view @msareen/tinker-note-cli version
```

This must equal `cli/package.json`'s version. If it's behind, **stop**. Tell
the user to run `cd cli && npm publish` first and say what you'd do after. A
release that links a package version nobody can install is worse than no
release.

Never work around a failing preflight. Report which check failed and let the
user decide.

### 3. Draft the release notes

Scope the log to the component's own paths, so an app release doesn't recite
CLI commits and vice versa:

```bash
PREV=$(git describe --tags --match 'cli-v*' --abbrev=0 2>/dev/null)
git log ${PREV:+$PREV..}HEAD --oneline -- cli connected-lib          # cli (connected-lib is bundled into it)
git log ${PREV:+$PREV..}HEAD --oneline -- desktop                    # desktop (PREV from --match 'desktop-v*')
git log ${PREV:+$PREV..}HEAD --oneline -- . ':(exclude)cli' ':(exclude)desktop'   # app
```

(No previous tag is normal on the first release — omit the range.)

Write notes for someone deciding whether to upgrade, not a commit dump:

- **Lead with anything that changes existing behaviour**, in its own section,
  even if it's technically backward compatible. Someone with a cron job needs
  to see it in the first screenful.
- Group the rest as Added / Fixed / Changed. Skip pure-docs and chore commits.
- Note migrations or new env vars, and their defaults, or say explicitly that
  none are needed.
- For a CLI release, mention app-version compatibility if the CLI consumes a
  server field the older app doesn't send yet.

### 4. Tag and release — ask before pushing

`AGENTS.md` requires explicit permission to push. Tagging and releasing are
outward-facing and hard to undo, so **show the tag name and the full notes and
get an explicit go-ahead** before running anything in this step.

```bash
git tag -a cli-v0.5.0 -m "cli 0.5.0"
git push origin cli-v0.5.0
gh release create cli-v0.5.0 --title "CLI 0.5.0" --notes-file <notes> --latest=false
```

`--latest=false` is required for **app and CLI** releases: only the desktop release is "Latest" (see the desktop steps above).

Use `--title "CLI <version>"` or `"App <version>"` so the two are
distinguishable in the releases list.

For a **CLI** release, end the notes with the install line and the npm link:

```markdown
---

**npm:** https://www.npmjs.com/package/@msareen/tinker-note-cli/v/0.5.0

```bash
npm install -g @msareen/tinker-note-cli@0.5.0
```
```

For a **desktop** release the installers are the assets on the release itself; there is no npm package. The notes should say whether the build is signed, and which server version it was tested against (the app reads `GET /api/version` `features` and warns on an older server).

For an **app** release, there is nothing to install — it's deployed with
`bun run pm2:update` on the host, which builds and restarts the app. Say that
instead of linking a package.

### 5. Report back

Give the user the release URL, the tag, and — for the CLI — the npm link. If
both components were released, list both separately.

## Recovering from a mistake

A pushed tag and a published release are visible immediately, so fix rather
than hide:

```bash
gh release delete <tag> --yes        # release first
git push origin --delete <tag>       # then the remote tag
git tag -d <tag>                     # then the local one
```

Re-tagging the same version is fine as long as nothing consumed it. A version
already on npm can never be reused — bump instead.
