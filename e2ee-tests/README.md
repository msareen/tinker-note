# E2EE vault test suites

Three complementary suites. All run against a **throwaway server** — never your live vault:

```bash
rm -rf /tmp/e2ee-test-vault && mkdir -p /tmp/e2ee-test-vault
env ORGANIZER_DIR=/tmp/e2ee-test-vault NEXTAUTH_URL=http://localhost:3097 \
    NEXTAUTH_SECRET=test-secret-test-secret-test-secret bun run dev --port 3097
```

## Local dev vault (localhost:3000)

The developer's everyday dev instance (`bun run dev`, `http://localhost:3000`, vault under `.dev-notes/manasvi-live/`) is an encrypted vault with a **throwaway test password**:

| What | Value |
|---|---|
| Vault Password | `TestData@1234` |

Use it to unlock the vault or to create an API key (Settings → Manage API Keys) when testing by hand, e.g. the CLI or `tinkernote mcp` against a real encrypted vault. It protects test data only; never reuse it for a real vault. The throwaway servers below (port 3097) create their own vaults and don't use it.

| Folder | What | Status |
|---|---|---|
| `gherkins/` | Full scenario catalogue (~417 scenarios, 17 tagged `@pending`) written for a `playwright-cli` agent runner. **Read `00-conventions.md` first** — accounts recipes, vocabulary, tags, locators and the verified UI strings every step quotes. | spec, verified against source |
| `api-tests/` | Smoke scripts using plain `curl`. Cumulative: `bash api-tests/run-all.sh` (needs a fresh server directory). | smoke only |
| `stagehand/` | Natural-language browser tests with Stagehand + a local Chrome. | smoke only |

## Gherkin files

| File | Area | Scenarios (`@pending`) |
|---|---|---|
| 01 | vault creation, unlock, `/api/vault` CAS | 29 (2) |
| 02 | encrypted notes, record ids, IndexedDB, attachments | 36 (4) |
| 03 | email/password accounts, lockout, rate limits, login recovery | 44 |
| 04 | devices & pairing, password change, Vault Key rotation | 35 (4) |
| 05 | enrollment (encrypt existing notes) & disable encryption | 55 (3) |
| 06a | offline sync loop, mutation queue, conflict rule | 17 |
| 06b | declassified publishing & share links | 15 (1) |
| 06c | CLI (incl. `sync`) & Ed25519 API keys | 34 |
| 06d | server guardrails & security | 17 |
| 10 | general: notes, files, folders, recycle bin | 47 (1) |
| 11 | general: navigation, pin/recent, sort, search, ordering | 37 |
| 12 | general: editor, media, settings, audit, public routes | 51 (2) |

`@pending` scenarios describe features not built yet or confirmed app bugs (each has a comment saying which) — a failure there is expected.

## Coverage map

| Gherkin file | API smoke | Stagehand smoke |
|---|---|---|
| 01 creation & unlock | 02 vault CRUD | tests 1, 3 |
| 02 notes & attachments | 03 (plaintext refusal) | test 2 |
| 03 email/password + recovery | 05 auth decoys | — |
| 04 devices / password / rotation | — | — |
| 05 enrollment & disable | 03, 04 | test 4 |
| 06a–06d sync, publish, CLI, security | 01 version | — |
| 10–12 general app | — | — |

## Not covered yet by anything executable

Devices and pairing, key rotation, offline sync, publishing, attachments, the enrollment/disable **wizards** (UI), email/password login, CLI sync, and all of the general app (10–12). They exist only as Gherkin.
