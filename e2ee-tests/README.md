# E2EE vault test suites

Three complementary suites. All run against a **throwaway server** — never your live vault:

```bash
rm -rf /tmp/e2ee-test-vault && mkdir -p /tmp/e2ee-test-vault
env ORGANIZER_DIR=/tmp/e2ee-test-vault NEXTAUTH_URL=http://localhost:3097 \n    NEXTAUTH_SECRET=test-secret-test-secret-test-secret bun run dev --port 3097
```

| Folder | What | Status |
|---|---|---|
| `gherkins/` | Full scenario catalogue (about 253 scenarios, including general app tests in 10–12) written for a `playwright-cli` runner. Read `00-conventions.md` first for tags and vocabulary. | complete spec |
| `api-tests/` | Smoke scripts using plain `curl`. Cumulative: `bash api-tests/run-all.sh` (needs a fresh server directory). | smoke only |
| `stagehand/` | Natural-language browser tests with Stagehand + a local Chrome. | smoke only |

## Coverage map

| Gherkin file | API smoke | Stagehand smoke |
|---|---|---|
| 01 creation & unlock | 02 vault CRUD | tests 1, 3 |
| 02 notes & attachments | 03 (plaintext refusal) | test 2 |
| 03 email/password + recovery | 05 auth decoys | — |
| 04 devices / password / rotation | — | — |
| 05 enrollment & disable | 03, 04 | test 4 |
| 06 sync, publish, CLI, security | 01 version | — |
| 10–12 general app (notes, pin, sort, search, media, settings) | — | — |

## Not covered yet by anything executable

Devices and pairing, key rotation, offline sync, publishing, attachments, the enrollment/disable **wizards** (UI), and email/password login. They exist only as Gherkin.
