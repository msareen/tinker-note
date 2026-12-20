# E2EE vault test suites

Three complementary suites. All run against a **throwaway server** — never your live vault:

```bash
rm -rf /tmp/e2ee-test-vault && mkdir -p /tmp/e2ee-test-vault
env ORGANIZER_DIR=/tmp/e2ee-test-vault NEXTAUTH_URL=http://localhost:3097 \
    NEXTAUTH_SECRET=test-secret-test-secret-test-secret bun run dev --port 3097
```

## Local dev vault (localhost:3000)

The developer's everyday dev instance (`bun run dev`, `http://localhost:3000`, vault under `.dev-notes/<name>/`, which is git-ignored) is an encrypted vault with a **throwaway test password**. The password is deliberately **not in the repository**: it lives in the untracked file `e2ee-tests/local-dev-vault.md` on the developer's machine (git-ignored; create it with one line, `Vault Password: <value>`). A fresh clone has no such vault; use a throwaway server (below) instead.

Use it to unlock the vault or to create an API key (Settings → Manage API Keys) when testing by hand, e.g. the CLI or `tinkernote mcp` against a real encrypted vault. It protects test data only; never reuse it for a real vault. The throwaway servers below (port 3097) create their own vaults and don't use it.

| Folder | What | Status |
|---|---|---|
| `gherkins/` | Full scenario catalogue (~1,000 scenarios) written for a `playwright-cli` agent runner. **Read `00-conventions.md` first** — accounts recipes, vocabulary, tags, locators and the verified UI strings every step quotes. | spec, checked against source (not yet executed) |
| `api-tests/` | Smoke scripts using plain `curl`. Cumulative: `bash api-tests/run-all.sh` (needs a fresh server directory). | smoke only |
| `stagehand/` | Stagehand 4 browser harness with deterministic-first steps and **Gemini-driven failure recovery** (`GEMINI_API_KEY`). See `stagehand/PLAN.md`. Suites 01 and 10 plus a ported smoke; the rest are the next wave. | harness + 2 suites |

## Gherkin files

| File | Area | Scenarios |
|---|---|---|
| 01 | vault creation, unlock, `/api/vault` CAS, tombstone | 38 |
| 02 | encrypted notes, record ids, IndexedDB, attachments, write guard | 45 |
| 03 | email/password accounts, lockout, rate limits, login recovery | 50 |
| 04 | devices & pairing, password change, Vault Key rotation | 43 |
| 05 | enrollment (encrypt existing notes) & disable encryption, re-enable | 61 |
| 06a | offline sync loop, mutation queue, conflict rule, vault-change rescue | 26 |
| 06b | declassified publishing & share links | 22 |
| 06c | CLI (incl. `sync`) & Ed25519 API keys | 48 |
| 06d | server guardrails & security | 28 |
| **07** | server-managed vaults, admin reset, vault-change safety | 116 |
| **08** | CLI browser login/logout, local + remote MCP, `install`/`uninstall` | 147 |
| 10 | general: notes, files, folders, recycle bin | 78 |
| 11 | general: navigation, pin/recent, sort, search, ordering, shortcuts | 84 |
| 12 | general: editor, media, settings (incl. the signed-in name), audit, accessibility | 121 |
| **13** | signup/approval, route protection, blog/discover, AI, PWA, mobile, retention | 114 |
| **17** | Todo plugin: board, checklist on the card, inline editing, share links, open as note, tags as filters, order, privacy, phone, CLI `todo` + MCP todo tools | 72 |

Extra tags used by 07/13: `@no-server-key` (server started without `SERVER_VAULT_KEY`), `@key-rotation` (server restarted with a new seed). `@pending` still means "feature not built or confirmed app bug; a failure is expected". Each `@pending` carries a comment.

## Coverage map

| Gherkin file | API smoke | Stagehand |
|---|---|---|
| 01 creation & unlock | 02 vault CRUD | suite 01, smoke |
| 02 notes & attachments | 03 | smoke |
| 03 email/password + recovery | 05 auth decoys | — |
| 04 devices / password / rotation | — | — |
| 05 enrollment & disable | 03, 04 | smoke |
| 06a–06d, 07, 08, 13 | 01 version | — (next wave, see `PLAN.md`) |
| 10 notes & files | — | suite 10 |
| 11–12 | — | — |
| 17 Todo plugin | — | — (executed by `web-todo.mjs`, 92 checks) |
| Print / Export to PDF | — | — (executed by `web-print.mjs`: an end-to-end and a server-managed account; needs `SERVER_VAULT_KEY` on the throwaway server) |

## Known app issues found while writing the specs (all `@pending`)

- `PUT /api/vault`: non-JSON/`null` body looks like a 500 (should be 400); `updateVault` has no lock, so two PUTs with the same `expectedRev` may both succeed.
- `PUT /api/blog/config` malformed JSON → bare 500; `GET /api/blog`/`/api/blog/post` with an unknown slug → 500 (HTML pages correctly 404).
- Signup folder-name length accepts 1 char though the message says 2–32; Google buttons show without credentials.
- Ctrl+B/I/K advertised in toolbar titles but unhandled in Code mode (Ctrl+K also in View); tree rows don't open on Enter/Space; dialogs lack focus trap and `role="dialog"`.
- Context-menu Publish/Share POST without `content` → 400; share-target redirects to a 404 `/editor/<path>`.
- Remote MCP key: `DELETE /api/keys` returns 403 (so `tinkernote logout` can't revoke it); `POST /api/keys` accepts `scope: "remote-mcp"` on a zero-knowledge vault.
- `AGENTS.md` says touch drag starts after a 600 ms long-press; the source has none outside move mode (use "Move…").

## Not executed yet

The Gherkin files are verified against source only. The next wave is to run them, via the Stagehand harness (suites 02–13 from `stagehand/PLAN.md`) and the `@api` scenarios via curl/playwright request.
