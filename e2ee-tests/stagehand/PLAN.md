# Stagehand E2E plan

Local, browser-driven end-to-end tests for tinker-note, built on Stagehand **v4** (`@browserbasehq/stagehand` 4.5.0, the npm `latest`; v3 is `v3-latest`). The scenario catalogue is `../gherkins/` (read `00-conventions.md` first). This file is the contract for everyone writing suites; the harness in `lib/` implements it.

## 0. Stagehand v4: what is different (verified against the 4.5.0 typings, not assumed)

| Old (v2/v3, what `smoke.e2e.ts` used) | v4 |
|---|---|
| `new Stagehand({ env: 'LOCAL', modelName, modelClientOptions })` + `init()` | `const browser = await localBrowser.launch({...})`, then `await Stagehand.create({ browser, model: { modelName: 'google/<model>', apiKey } })` |
| `stagehand.page` | `(await browser.context.pages())[0]`; the context is only usable **after** `Stagehand.create({ browser })`, even for key-less runs |
| `act()` returns a plain object | `{ data: { success, message, actions }, metadata: { cache, usage } }`. `success: false` does not throw: the harness converts it |
| `extract({instruction, schema})` | `extract(instruction, zodSchema, opts)` -> `{ data }`; zod is pinned to **4.6.6** (Stagehand's own copy; a mismatch breaks the types) |
| Playwright `Page` | Stagehand's own `Page`: `goto/reload/evaluate/locator/getByRole/getByText/keyPress/type/screenshot/snapshot/waitForSelector/addInitScript/onConsole/onResponse`. **No** `page.route`, no `on('dialog')`, no `keyboard`, no right-click, `Locator.nth()` must be >= 0, no `getAttribute/waitFor/press` on Locator |
| Model string | `provider/model`: Gemini is `google/gemini-3.8-flash`. Per-call `model:` override on `act/observe/extract` (used for cheap act vs. stronger recovery) |
| Caching | `cache: true` on `Stagehand.create` and per call; each result carries `metadata.cache.status` (HIT/MISS/DISABLED) and token usage, which the report aggregates |
| `act(Action)` | `observe()` returns `Action[]`; passing one back to `act()` replays it without another LLM call: used by recovery so candidates can be vetted by `guardAiAction` first |

Consequences baked into the harness: native dialogs and request faults are done by an **in-page init script** (`lib/pageScripts.ts`), right-click is a dispatched `contextmenu` event, and key presses go through `page.keyPress('Control+S')`.

## 1. Goals and non-goals

Goals
1. Executable coverage of the gherkin files, `@smoke` first, with **deterministic assertions** (HTTP `fetch`, disk reads, DOM text). A pass never depends on a model's reading of the page.
2. The model is a *fallback and a medic*, never a judge: `act()` when a selector drifts, AI-driven **recovery** when the UI is in the wrong place; both visible in the report.
3. Runs on a laptop with one command and no key (deterministic mode), cheaply with a key.

Non-goals: load testing (see `scripts/loadtest`), the `@manual` scenarios, `@api` scenarios better served by `../api-tests` (reuse them, don't port), visual regression.

## 2. Environment

| Item | Value |
|---|---|
| App server | throwaway `bun run dev --port 3097` started by `lib/server.ts` (or `production: true` for `next start`) |
| `ORGANIZER_DIR` | `<os tmp>/e2ee-test-vault`, passed **in the child env on the command line**, so a globally exported `ORGANIZER_DIR` cannot win. Override with `E2E_ORGANIZER_DIR` |
| Other env | `NEXTAUTH_URL=http://localhost:3097`, `NEXTAUTH_SECRET=test-secret-...`; `MCP_PORT` is stripped |
| Safety | `assertSafeTarget()` runs before every start/wipe: refuses port 3000/80, non-local hosts, dirs outside the OS temp dir (unless `E2E_ALLOW_NON_TMP_DIR=1`), anything matching a real vault path. The runner never reuses a server it did not start unless `E2E_REUSE_SERVER=1` |
| Browser | Local Chrome via `localBrowser.launch` (headed by default, `E2E_HEADLESS=1`/`CI=1` headless), 1280x800 (the gherkins assume the desktop layout) |
| Fresh vault dir | `TestServer.restart()` = stop, wipe, start (also resets in-memory caches/rate limits). Per **suite** when it needs a pristine server (`freshServer: true`, or `serverOptions.env` such as `SERVER_VAULT_KEY`); otherwise isolation is per **test** by account |
| Isolation | each test registers its own account (unique email + folder) and its own browser profile; no test reads another's data. Rate limits are dodged with a fresh `X-Forwarded-For` per request (`uniqueIp()`) |
| `@two-clients` | `t.client('A')` and `t.client('B')`: two separate Chrome launches, each with its own `userDataDir` => separate IndexedDB/localStorage/cookies. Install the same session cookie in both (`installSession(acct)`). One Stagehand instance per client |
| Secrets | the Gemini key is read **only** from `process.env.GEMINI_API_KEY`; never written, logged or put in an artifact (`redact()` runs on every prompt and artifact). No `.env` file is created |

## 3. Suite breakdown (maps to gherkin files)

Suite file = `suites/<NN>-<topic>.e2e.ts`, registered with `e2eSuite({ id, gherkin })`; test ids are `<NN>-<slug>` (also the quarantine key and artifact dir).

| Suite | Gherkin | Topic | Server | Account recipe | Status |
|---|---|---|---|---|---|
| smoke | 01+02+05 subset | vault -> note -> lock/unlock | shared | separate-password | **done** (`smoke.e2e.ts`) |
| 01 | `01-vault-creation-and-unlock` | create/unlock/recovery key/.vault.json CAS | shared | separate-password; `@login-password` for unlock | **done (template)** |
| 02 | `02-notes-and-attachments` | encrypted notes on disk, record ids, IndexedDB, attachments | shared | login-password (encrypted from birth) | next |
| 03 | `03-email-password-accounts` | register/login/lockout/recovery/rate limits | **fresh** (rate-limit buckets) | none: the UI registers | next |
| 04 | `04-devices-password-and-rotation` | pairing, password change, VK rotation | shared | login-password, `@two-clients` | next |
| 05 | `05-enrollment-and-disable` | wizards, guardrails | shared | separate-password + seeded plaintext notes | next |
| 06a | offline sync | sync loop, mutation queue | shared | plain, fault injection via `failRequests`/offline | next |
| 06b | publishing and sharing | declassified copies, `confirm()` | shared | plain + login-password | next |
| 06c | CLI and API keys | `@cli`: spawn `bun run cli` against :3097 | shared | login-password | next |
| 06d | server guardrails/security | mostly `@api`: prefer `../api-tests` + fetch | shared | any | next |
| 07 | server-managed vaults (topic, being written) | `access: server-managed`, admin reset, vault-change safety | **fresh** + `SERVER_VAULT_KEY=TestServer.newServerVaultKey()` | register with the server-managed protection choice | planned |
| 08 | MCP / CLI browser auth (topic, being written) | `/cli-auth` verification code, `tnkc_` code, remote MCP key (`/mcp` needs `MCP_PORT` at **build** time, so `production: true`) | **fresh** | login-password, server-managed | planned |
| 10 | `10-general-notes-and-files` | notes, folders, rename/move/delete, recycle bin | shared | plain (separate-password + "Not now") | **done (template, smoke subset + dialog + two-clients)** |
| 11 | `11-general-navigation-search-ordering` | pin/recent, sort, search, DnD | shared | plain (search needs `@plain-only`) | next (DnD = real pointer moves via `page.dragAndDrop` or `page.click/hover` + `evaluate` mouse events) |
| 12 | `12-general-editor-media-settings` | editor, media, settings, audit | shared | plain / login-password | next |
| 13 | accounts/admin/blog/AI/PWA (topic, being written) | admin approval, blog public pages, AI (needs `GEMINI_API_KEY`; mock via `failRequests` for error paths), PWA/offline | shared, blog/AI **fresh** | mixed | planned |

Gherkin -> suite mapping rule for the follow-up wave: **one Scenario = one `s.test(...)`**, `@api` scenarios use `apiFor(acct)` and need no browser (`t.client()` is only opened when called), tags copied verbatim.

## 4. Tags and run order

Tags are copied from the gherkin Scenario onto `s.test(id, title, tags, ...)`.

- `E2E_TAGS=@smoke,@ui` include (any-of); `E2E_SKIP_TAGS` defaults to `@manual`. `bun run e2e --tags @smoke`.
- `@pending` tests are **implicitly quarantined** (they run, are reported, can never fail the run). A pending test that starts passing shows as `QUARANTINED (passed)`: promote it.
- `@api` tests need no browser; `@cli` shell out; `@two-clients` open two clients; `@plain-only` use `startPlainAccount`, `@login-password` use `registerPasswordAccount`.
- **Run order:** 1) `smoke.e2e.ts`, 2) suites in numeric order, `@smoke` tests of *all* suites first via `--tags @smoke`, then the full pass. `scripts/run.ts` starts the one shared server, runs each file as its own `bun test` process (isolation + per-suite reports), then merges.

## 5. Data seeding and assertions

Seed through the **API or disk**, never through the model:

| Need | Use |
|---|---|
| account (encrypted from birth) | `registerPasswordAccount()`: real `lib/crypto/keyring.ts` `createVault` + `POST /api/auth/register` + approve in `.users.json` |
| signed-in browser | `signInApi(acct)` (NextAuth credentials over HTTP) then `client.installSession(acct)` (cookie injection): no Argon2id in the browser, no login UI unless the suite is *about* login |
| "separate-password" account | `makeSeparatePasswordAccount()`: register + approve + sign in, delete `<vault>/.vault.json`, **never sign out** |
| plain account | `startPlainAccount(c)` = the above + click "Not now - keep using notes without encryption" |
| notes | `apiFor(acct)('/api/files', { method:'POST', json })` or `seedPlainNotes(acct, {...})` (only before a vault is enrolled: it writes plaintext straight to disk) |
| recovery key | `captureRecoveryKey(c)` reads the DOM text with `RECOVERY_KEY_RE`. A model must never transcribe a secret |
| fault injection | `c.failRequests(/api\/vault/, { status: 500, times: 1 })` or `{ mode: 'abort' }` (replaces `page.route`) |
| native dialogs | `await c.expectDialog({ type: 'prompt', includes: 'New name', text: 'c' })` **before** the click |
| force sync | `c.forceSync()` |
| lock the vault | `c.reload()` (clears `state.unlocked`) |

Assertions (`check()`): `apiFor(acct)` fetches (assert method, status **and** `error` code), `acct.dir.read/exists/list` for "written on disk", `c.has/c.text`/locators for DOM. `expect()`-style failures inside a `check` are normalised to `AssertionFailure`. A check may **poll** (`{ timeoutMs }`) because autosave/sync are async; it may not change app state.

## 6. Failure recovery (AI-driven, bounded, never masks bugs)

```
step(c, name, { det, ai, post, expect, restore })
 |- 1. det()                     deterministic selector/Page code   -> pass (via: det)
 |- 2. det threw?  ai: act()     Stagehand fallback, cheap model     -> pass (via: ai, selectorDrift: true)
 |- 3. post()                    "did the interaction take effect?" (cheap, deterministic, polled)
 '- any failure of 1-3 (not an assertion):
      evidence  -> screenshot, a11y tree, body text, DOM probe, console errors, page errors,
                   failed requests (injected ones marked), native dialogs, server log tail
      classify  -> rules first (lib/recovery/classify.ts), LLM second opinion only for unknown/low confidence
      strategy  -> from a closed plan per category; escalates on repeat
      rerun     -> the SAME step (det, then ai with the rephrased instruction), then post()
      loop      -> bounded by budgets; each attempt logged
```

**Failure categories -> strategies** (`lib/recovery/classify.ts`, table in `PLAN`):

| Category | Signal (deterministic) | Strategy 1 -> 2 |
|---|---|---|
| `assertion` | `AssertionFailure` / bun `expect` error | **never recovered** |
| `app-bug` | non-injected 5xx or transport failure, uncaught page error/rejection | **never recovered**, fails as app bug |
| `unexpected-dialog` | native dialog nobody queued (harness cancelled it) | abort (the dialog is the finding) |
| `vault-relock` | "Unlock your vault" visible while the step expected unlocked | re-unlock with the account's Vault Password -> reload + restore |
| `session-expired` | bounced to `/login` | re-sign-in via API + `/editor` -> reload + restore |
| `stale-overlay` | `[role=dialog]`/`aria-modal` open, not expected by the step | Escape / known close selectors / AI-observed dismiss control -> reload + restore |
| `toast-overlay` | toast visible and error mentions interception | wait for it to expire -> dismiss |
| `navigation-drift` | `location.pathname` != `expect.path` | navigate to `expect.path` (re-unlock if needed) -> reload |
| `slow-load` | "Checking vault..." / `aria-busy` / "Couldn't reach your vault" | wait for settle (20 s) -> reload |
| `element-missing` / `unknown` | timeout on an otherwise clean page | `observe()` + re-plan -> rephrase and retry |

**Hard rules (enforced in `lib/recovery/loop.ts`, unit-tested):**
1. Assertions are never retried or classified; `check()` throws `AssertionFailure` and recovery refuses it by type.
2. `app-bug` evidence ends recovery before any strategy runs. The rule order puts "the app is at fault" signals *above* "something is in the way", so an overlay cannot hide a 500.
3. Strategies are a closed set; the LLM may pick one only from `allowedStrategies(category)`. It may **escalate** a failure to `app-bug` but can never downgrade `app-bug`/`assertion` (those are decided before it is consulted).
4. Recovery only dismisses, unlocks, navigates, waits and re-plans the same step. `guardAiAction()` rejects any AI candidate whose description names a data-changing control (delete, disable, decrypt, rotate, sign out, reset, publish, share, ...) unless the step's own instruction asked for it. Recovery never calls `check()` and never writes vault data.
5. A recovered step is recorded `recovered` and **flagged** when the evidence suggests the app misbehaved: a vault re-lock or lost session *without a reload* (the app should not drop state), or multiple attempts for one category. Flagged recoveries are listed under "Flagged recoveries (review)" in the report; in **strict mode** (`CI=1` or `E2E_STRICT_RECOVERY=1`) they fail the run (exit code 3 from the merge, and the suite `afterAll` throws).
6. Selector drift (det failed, ai worked) is not recovery: status `passed` with `selectorDrift`, listed so the det selector gets updated.

**Budgets** (`lib/recovery/budget.ts`, env-tunable): 2 attempts per step, 5 per test, 25 per run, 10 minutes of recovery wall clock per run. When exhausted the step fails with the budget as its reason.

**Provider interface** (`lib/recovery/provider.ts`): `RecoveryProvider.classify({ evidence, instruction, allowedCategories, allowedStrategies }) -> { category, strategy, reasoning, rephrased } | null`. Default `GeminiRecoveryProvider`: `@google/genai`, `apiVersion: 'v1beta'`, JSON `responseSchema` with enum-constrained fields, `thinkingLevel: LOW` for Gemini 3+ (MINIMAL is rejected with 400), default temperature for 3+ (explicit 0 only for 2.x). Replies are re-validated by `parseVerdict` against the closed sets. Unit tests inject fakes; no key needed.

**Native dialogs** (`pageScripts.ts`): `alert/confirm/prompt` are replaced in-page; scripted answers are matched by type and optional message substring; **unqueued dialogs are cancelled and recorded `expected: false`**, which classifies as `unexpected-dialog`. Assert on `await c.dialogs()` to check the app asked what it should have. Limitation: the app's call is exercised, the browser's dialog chrome is not; the queue lives in the page, so queue after a reload, not before.

**Escape hatch / quarantine**: `quarantine.json` (optional) `{ "<test id>": { "reason": "...", "expires": "2027-01-31", "mode": "run" | "skip", "owner": "..." } }`, or inline `s.test(..., { quarantine: 'reason' })`. `run` (default) still executes and reports (`QUARANTINED (failed)` never fails the run); `skip` doesn't execute. Entries **expire**: an expired or malformed entry fails the test, so quarantine can't rot. `@pending` is quarantined implicitly.

**Report** (per suite `artifacts/<runId>/report.<suite>.{json,md}`, merged into `report.json`/`report.md` by `scripts/merge-reports.ts`): per-test status `passed | recovered | failed | skipped | quarantined-*`, per-step `passed | recovered | failed`, `via` (`det|ai|recovery`), recovery attempts (category, strategy, source rules/llm, ok), flagged reasons, selector drift, AI calls / cache hits / tokens. Evidence files live under `artifacts/<runId>/<testId>/step-N-<slug>/`. The report header states whether AI was on (`GEMINI_API_KEY` unset => AI recovery and `act()` fallback are skipped and the report says so; deterministic steps still run).

## 7. Commands

```bash
cd e2ee-tests/stagehand && bun install            # includes Stagehand 4.x and @google/genai (own package; root install not needed)
bun run test                                      # unit tests: classification, budgets, loop, report, quarantine, provider (no browser, no key)
bun run typecheck
bun run e2e:probe                                 # key-less proof that browser + hooks + recipes work (starts :3097)
bun run e2e --no-ai --headless                    # whole suite, deterministic only
bun run e2e --tags @smoke                         # smoke of every suite, first
bun run e2e --suite 01,10                         # chosen suites
GEMINI_API_KEY already exported:  bun run e2e     # act() fallback + AI recovery on (never put the key in a file)
CI=1 bun run e2e --headless                       # headless + strict recovery
```

Useful env: `E2E_PORT`, `E2E_ORGANIZER_DIR`, `E2E_REUSE_SERVER=1`, `E2E_KEEP_SERVER=1`, `E2E_AI=0`, `E2E_AI_CACHE=0`, `E2E_TAGS`, `E2E_SKIP_TAGS`, `E2E_STRICT_RECOVERY`, `E2E_RECOVERY_PER_STEP|PER_TEST|PER_RUN|MAX_MS`, `STAGEHAND_ACT_MODEL`, `STAGEHAND_RECOVERY_MODEL` (both default to `GEMINI_MODEL`, default `gemini-3.8-flash`).

Exit codes: 1 any failed test, 3 flagged recoveries in strict mode, else 0.

## 8. Cost and time budget

- **Deterministic first.** Every step has a `det`; the model only runs when it throws. A healthy run makes **zero** model calls (`--no-ai` is the baseline and what CI runs on PRs).
- **Caching.** `cache: true` on `Stagehand.create` and every `act/observe/extract`; the report shows `cacheHits` vs `calls`. Keep `ai:` instructions **stable strings** with `variables` (`%pw%`) for values, so identical steps hit the cache across runs and accounts.
- **Two models.** `STAGEHAND_ACT_MODEL` (cheap; fallbacks) vs `STAGEHAND_RECOVERY_MODEL` (stronger; recovery `observe/act` and the classifier). Both default to `GEMINI_MODEL`; set a smaller one for act once measured.
- **Classifier calls** only on `unknown` / low-confidence verdicts, once per attempt, <= 2 attempts per step, small prompt (`evidenceDigest` caps the body at 2.5 KB).
- **Wall clock** (measured keyless on this machine): server cold start ~15-60 s once per run (dev mode), suite 01 = 5 tests in ~17 s, suite 10 = 4 tests in ~20 s. Budget ~4 s/test deterministic; with AI fallback add 3-10 s per fallback. Target: `@smoke` of every suite < 5 min, full run < 30 min.
- Argon2id in the browser (vault create/unlock) is the slow step: use `postTimeoutMs: 60_000`.

## 9. Flake policy

1. A flake is a bug in the test or the app; "retry until green" is not a policy. There is **no automatic whole-test retry**.
2. Allowed waiting: polled `post`/`check({timeoutMs})`, and recovery's bounded `wait-and-retry`. No fixed sleeps except where the gherkin says a timing is the thing under test.
3. A step that needed recovery twice in the last N runs is a signal, not a success: it appears in the `recovered` list; fix the root cause (add a `post`, wait for the right condition) or quarantine with an expiry.
4. Selector drift entries must be fixed within the week (update the `det` selector).
5. Flagged recoveries are triaged as potential app bugs first (strict mode on CI).
6. Quarantine requires a reason, an owner and an expiry <= 30 days; expiry fails the test.
7. Never "fix" a failing assertion by loosening it; if the app changed intentionally, update the gherkin and the check together.

## 10. Writing a suite (copy `suites/01-vault-creation.e2e.ts`)

```ts
e2eSuite({ id: '05', title: '...', gherkin: '05-enrollment-and-disable.feature' }, (s) => {
  s.test('05-encrypt-now', 'Encrypt existing notes', ['@smoke', '@ui'], async (t) => {
    const c = await t.client()                      // closed automatically
    const acct = await startAtCreateVault(c)        // account recipe (HTTP + disk)
    seedPlainNotes(acct, { 'a.md': 'x' })
    await createVaultViaUi(c); await acknowledgeRecoveryKey(c)
    await step(c, 'open Vault Security', { det: ..., ai: 'open Settings and click Vault Security', post: ..., expect: { modal: true } })
    await check(c, 'a.md is an envelope', async () => isEnvelope(acct.dir.read('a.md')), { timeoutMs: 30_000 })
  })
})
```
Rules: interactions in `step` (give `det`, an `ai` fallback that does not name destructive controls unless intended, a `post`); every claim in `check`; tell the harness what the step expects (`expect: { unlocked, modal, path, allowStatuses }`) so a lock screen or modal is judged correctly; set `c.state.unlocked` when you unlock; use the verified strings in `lib/constants.ts#UI`.

## 11. Known limits

- Dialogs and fetch faults are in-page stubs (no `page.route`): XHR, service-worker and `<img>` requests are not intercepted; real browser dialog UI is not exercised.
- No real right-click or drag in the v4 `Page` beyond `dragAndDrop(x1,y1,x2,y2)`: context menus use a dispatched `contextmenu` event.
- Stagehand `cache` is Stagehand's own (see `metadata.cache`); hit rates depend on stable instructions/DOM.
- Real Google OAuth is not automated: the separate-password recipe stands in.
- `bun test` at the **repo root** also discovers `tests/*.test.ts` here (they are pure and fast); the `*.e2e.ts` suites are never picked up.

## 12. Targets (web today, React-served web and Electron later)

The suites must give the same results however the app is delivered. Only the *target* changes (design in `feature/react-migration/testing.md`):

| `E2E_TARGET` | Delivery | Status |
|---|---|---|
| `web-dev` (default) | `bun run dev --port 3097` | works today (Next); after the migration the same command serves Vite + the new server |
| `web-prod` | `bun run build && bun run start --port 3097` | needed for service-worker/offline scenarios |
| `next` | the pre-migration build, kept as the regression baseline during the migration | reference |
| `desktop-connected` | Electron renderer + a throwaway server, attached over CDP | planned (migration Phase 7) |
| `desktop-local` | Electron Local mode on a temp workspace, no server | planned (Phase 8) |

Rules for suite authors, so every suite runs unchanged on every target:
- Never hardcode the framework: start/stop through `lib/server.ts`, which only uses `bun run dev|start --port` (those script names are frozen by the migration).
- Never use Next-only URLs (`/_next/...`, NextAuth internals). Use the auth helpers in `lib/accounts.ts`; they hide the session format.
- Tag scenarios that cannot run on Local mode `@connected-only`; tag scenarios that must also pass inside Electron `@desktop-applicable`.
- Use the in-page dialog stubs (`pageScripts.ts`); on desktop the harness swaps in the test-only IPC hook. Do not call native dialogs directly.
- Assertions on disk read the vault path of the target (`VAULT_ROOT` for server targets, the temp workspace for `desktop-local`).

## 13. Keeping suites in sync with the Gherkins

Each test declares the scenarios it implements (`covers`); `e2ee-tests/scripts/coverage.ts` (to be written in migration Phase 0) diffs that against the `.feature` files and produces `e2ee-tests/COVERAGE.md`. CI fails when a `@smoke` scenario has no test, or a test points at a scenario that no longer exists.
