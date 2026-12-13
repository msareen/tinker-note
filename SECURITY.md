# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository. Include what you found, how to reproduce it, and the
version (`GET /api/version`, `tinkernote whoami`, or Settings → Desktop in the desktop app).

You can expect an acknowledgement within a week. This is a personal project maintained by one person: there is no
bounty and no SLA, but reports are taken seriously and credited (if you want) in the release notes.

## Supported versions

Only the **latest release of each component** receives security fixes:

| Component | Where | Fixed in |
|---|---|---|
| App / server | self-hosted (`app-v*` tags) | the next `app-v*` patch; you deploy it |
| CLI and local MCP server | npm `@msareen/tinker-note-cli` | the next `cli-v*` patch |
| Desktop app | GitHub Releases (`desktop-v*`) | the next `desktop-v*` patch, via the in-app updater |

## What the security model is (and is not)

- With **end-to-end encryption** on (always, for email/password accounts), notes and attachments are encrypted in the
  client with a key the server never receives; a compromised server or disk shows ciphertext. Metadata (file names,
  folder structure, sizes, timestamps) is **not** hidden. Notes you **publish or share** are copied to the server in
  plaintext on purpose.
- A **server-managed** vault is an opt-in mode in which the server holds a wrapped copy of the key so it can search and
  serve remote MCP; there the server operator can read your notes. The UI says so.
- The desktop installers are **not code-signed yet**. Each release has SHA-256 sums and a build-provenance attestation
  (`gh attestation verify <file> --repo msareen/tinker-note`); until signing exists, updates rest on TLS, GitHub and the
  hash in `latest.yml`.
- Out of scope: attacks that need an already-compromised device or browser profile, denial of service by an
  authenticated user against their own vault, and findings in a dependency with no demonstrated impact here.
