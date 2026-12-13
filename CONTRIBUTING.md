# Contributing

Thanks for looking. This is a small project; a short issue before a large change saves everyone time.

## Setup

```bash
bun install
bun run setup        # writes .env.local (ORGANIZER_DIR, NEXTAUTH_*, optional TRUST_PROXY, …)
bun run dev          # http://localhost:3000
```

`AGENTS.md` is the long-form description of the architecture and the rules below.

## Before you open a PR

```bash
bun run typecheck
bun test             # all of it; the security tests (lib/*Confinement*, server/*Hardening*) must stay green
```

Touching the desktop app: `bun run --cwd desktop typecheck`, `bun test desktop`, and the Electron checks in
`desktop/README.md`. Touching the CLI: `bun run mcp:build`.

## Rules that are not negotiable

- **No secrets, and nothing personal, in commits**: no `.env*`, keys, tokens, real hostnames, real email addresses, or
  real notes. Use `example.com` / `example.test` and generated values in tests and docs.
- **Throwaway servers only.** Tests and manual runs use their own `ORGANIZER_DIR` in a temp folder
  (`env ORGANIZER_DIR=/tmp/test-vault bun run dev --port 3097`). Never point a test at a real vault: a global
  `ORGANIZER_DIR` environment variable beats `.env.local`.
- **A security fix comes with a test that fails without it.**
- Paths from a client go through `resolveUserPath`/`assertUserPath`; the server's own files never come from a client
  value (see AGENTS.md, "Paths a client supplies").
- Every mutating API route calls `invalidateCache()` and `logAudit(...)`.
- Don't weaken a security check to make a test pass; say what is wrong.

## Commits and releases

Small commits with a message that says why. Releases are cut by the maintainer (see the `git-release` skill):
three components, three tag prefixes (`app-v*`, `cli-v*`, `desktop-v*`).

## Reporting a vulnerability

Not here: see [SECURITY.md](SECURITY.md).
