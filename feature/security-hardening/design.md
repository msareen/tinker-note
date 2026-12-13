# security-hardening — design

## 1. Threat model

**Assets:** other users' vaults and the server's own files (`.users.json`, `.auth.json`, `.api-keys.json`, `.env.local` with `NEXTAUTH_SECRET` and `SERVER_VAULT_KEY`); the Vault Key of anyone whose device is signed in; the integrity of the desktop installers and the update channel.

**Attackers, in order of how much this release is about them:**

1. **An approved user of a shared server** (or anyone who gets one account through registration). Can call every authenticated API with valid input. Must not be able to reach anything outside their own vault directory, and must not be able to run script in another user's browser.
2. **An anonymous visitor** to the public pages (`/blog`, `/share`, `/discover`, `/api/blog/*`) and the unauthenticated auth endpoints.
3. **A person who reads the source** (the repo is public). Everything in this document assumes that.
4. **Someone who can publish a release or influence a build** (stolen token, compromised dependency): they would reach every desktop user who updates.
5. **Local malware on a desktop machine.** Out of scope except where a cheap hardening (fuses) closes an obvious door.

**Not defended, by design:** a malicious server operator against a *server-managed* vault; a compromised browser/OS; the trust model of first-party plugins (see AGENTS.md "Trust model").

## 2. Principles

- **Confine at the one place that resolves paths.** `resolveSafePath` is the choke point for filesystem access. Policy that applies to *every* caller (no dot-segments for user-supplied paths) belongs there, with an explicit, named, internal-use variant for the server's own metadata files. Callers do not each re-implement a check.
- **Never trust a name read back from a user-writable file.** A value that came out of `.recycle.json`, `.media.json`, `.app-state.json` or any `.plugin-data/` file is user input. Validate its shape on read and take the basename before joining it to a directory.
- **Sanitize last.** Nothing may transform HTML after the sanitizer runs. If the client needs raw text (mermaid source), carry it in a data attribute or a text node, never by un-escaping sanitized markup.
- **Serve user content as inert.** Anything a user can upload and another party can fetch is served with a type from a fixed allowlist, `nosniff`, a sandbox CSP and, for anything not a raster image, audio or video, `Content-Disposition: attachment`.
- **Headers are defence in depth, not a substitute** for the two rules above. Both are done; neither replaces the other.
- **Fail closed and say why.** A rejected path returns `400 invalid-path`/`404`, never a stack trace; the audit log records the attempt (path only).
- **Reproducible builds.** Installers come from a committed lockfile, pinned tooling and pinned actions.

## 3. Decisions

| # | Decision | Alternatives rejected |
|---|---|---|
| H1 | Reject any path segment beginning with `.` for **user-supplied** paths in files, rename, copy, folders, recycle, media (central, in `resolveSafePath`'s caller-facing variant). Server-internal reads of its own dot-files use `resolveInternalPath`. | Per-route checks (drift); a deny-list of known names (misses `.plugin-data`, future files). |
| H2 | Names read from `.recycle.json` / `.media.json` are validated by schema on read (`path.basename(x) === x`, no separators, no `..`, length cap) and the entry is dropped (and logged) if invalid. | Sanitising silently (hides tampering). |
| H3 | Existing vaults are scanned once (a script, plus an optional startup check) for `.recycle.json`/`.media.json` entries with names containing separators or `..`; findings are reported, not auto-deleted. | Auto-repair (could destroy evidence of exploitation). |
| H4 | Mermaid source is emitted as `<pre class="mermaid">` with the text escaped by the sanitizer, and the client reads `textContent`. No post-sanitize pass. | Running DOMPurify twice (still transforms after the last sanitize). |
| H5 | The public media route serves a fixed type allowlist (jpeg, png, gif, webp, avif, audio/video types); SVG is not allowed there. The upload route keeps accepting SVG for the owner's own editor, served from the authenticated route with the sandbox CSP. | Sanitising SVG on upload (large, error-prone surface). |
| H6 | One Hono middleware sets the baseline headers. Server-rendered public pages get a strict CSP (`script-src 'self'` plus a hash for the theme-init script); the SPA gets a CSP measured against what Vite emits, rolled out report-only first. | One CSP for everything on day one (would break the SPA silently). |
| H7 | Client IP for rate limiting comes from `CF-Connecting-IP` when `TRUST_PROXY=cloudflare`, the rightmost-trusted `X-Forwarded-For` hop when `TRUST_PROXY=<n>`, else the socket address. Default is the socket address. | Trusting the first `X-Forwarded-For` (today's bug). |
| H8 | `POST /api/keys` becomes session-only; key assertions require `exp - iat <= 300`. Tokens already issued keep working. | Revoking old keys (breaks every CLI install). |
| H9 | Desktop: set Electron fuses in `electron-builder.yml` and assert them in `packaged.mjs`; the e2e harness attaches without the inspect fuse by using a test-only unpacked build, not by weakening the shipped fuses. | Leaving defaults and fixing the README text. |
| H10 | The first signed release (SignPath) is the baseline for updater publisher checks; until then updates are authenticated only by TLS + GitHub + the hash in `latest.yml`, and the README says so. | Hiding the limitation. |
| H11 | History rewrite (emails) is **optional** and decided in Phase 7, after all code phases merge. Secrets need none. | Rewriting early (invalidates open PRs and tags for no security gain). |

## 4. Verification approach

- Unit/integration tests live next to the code (`lib/*.test.ts`, `server/**/*.test.ts`) and run in `bun test`; each finding's test is named with its ID (`S-01: recycle restore ignores a traversing fileRecycleName`).
- Exploit tests use a temp `ORGANIZER_DIR` and `createApp().fetch`, never a listening port on the real vault.
- Browser-level checks (mermaid XSS, headers, SPA still loads under the CSP) reuse the throwaway-dev-server pattern from `e2ee-tests/web-*.mjs`.
- Desktop: `bun test desktop`, `desktop/e2e/packaged.mjs` (adds a fuse assertion), and a Windows spawn test for D-02.
- Each phase ends with the full gate: `bun test`, `bun run typecheck`, `bun run build`, and the relevant e2e scripts.

## 5. Out of scope

Multi-user abuse controls beyond rate limits, a WAF, penetration testing of Cloudflare/Tailscale, re-architecting sessions as server-side (S-11 documents the trade-off rather than changing it), macOS notarisation (needs a paid Apple account), and the SignPath integration itself (tracked separately once the repo is public).
