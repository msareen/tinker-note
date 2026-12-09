/**
 * Client = one browser (one Chrome profile = one IndexedDB/localStorage world) + optional Stagehand.
 * Two Clients give the gherkins' "browser A / browser B" (@two-clients).
 *
 * Stagehand v4 notes (verified against 4.5.0 typings, not assumed):
 *  - `localBrowser.launch()` -> `Stagehand.create({ browser, model })`; there is no `new Stagehand({env})`/`stagehand.page`.
 *  - results are `{ data, metadata }` (act: data.success; extract: data; observe: data = Action[]).
 *  - Page has no route()/dialog events/keyboard object: see pageScripts.ts and `press()` below.
 *  - models are "provider/model" strings; Gemini is `google/<model>`.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localBrowser, Stagehand, type Locator, type Page, type StagehandBrowser } from '@browserbasehq/stagehand'
import { ACT_MODEL, AI_CACHE, AI_ENABLED, AI_TIMEOUT_MS, BASE, GEMINI_API_KEY, HEADLESS, RECOVERY_MODEL, VIEWPORT } from './config.ts'
import { HOOKS_SCRIPT, PROBE_SCRIPT, READ_HOOKS } from './pageScripts.ts'
import { AssertionFailure, type DialogRecord, type DomProbe, type NetRecord } from './recovery/types.ts'
import type { Account } from './accounts.ts'

export interface AiUsage { calls: number; cacheHits: number; inputTokens: number; outputTokens: number }

export class NoAiError extends Error {
  constructor(what: string) {
    super(`AI is not available (${what}); the deterministic path failed and there is no fallback`)
    this.name = 'NoAiError'
  }
}

export class Client {
  readonly usage: AiUsage = { calls: 0, cacheHits: 0, inputTokens: 0, outputTokens: 0 }
  consoleErrors: string[] = []
  httpFailures: NetRecord[] = []
  /** What the test believes about the world. Drives "is this lock screen unexpected?". */
  state = { unlocked: false }
  account: Account | null = null
  /** Set by recovery's rephrase strategy; consumed by the next ai attempt. */
  rephraseLevel = 0
  llmRephrase: string | null = null
  testDir = ''

  private constructor(
    readonly name: string,
    readonly browser: StagehandBrowser,
    readonly page: Page,
    readonly sh: Stagehand,
  ) {}

  static async open(name: string, opts: { headless?: boolean } = {}): Promise<Client> {
    const browser = await localBrowser.launch({
      headless: opts.headless ?? HEADLESS,
      viewport: VIEWPORT,
      // A private profile per client = its own IndexedDB and localStorage ("separate browser contexts").
      userDataDir: mkdtempSync(join(tmpdir(), `e2e-profile-${name}-`)),
      acceptDownloads: true,
      downloadsPath: mkdtempSync(join(tmpdir(), `e2e-dl-${name}-`)),
    })
    
    // v4: the browser context is only usable once Stagehand.create({ browser }) has attached it, so a Stagehand
    // instance exists even without a key; without a model it simply must not be asked to act/observe/extract.
    const sh = await Stagehand.create({
      browser,
      ...(AI_ENABLED ? { model: { modelName: ACT_MODEL, apiKey: GEMINI_API_KEY } } : {}),
      cache: AI_CACHE,
      selfHeal: true,
      logging: { level: 'warn', format: 'pretty' },
    })
    const page = (await browser.context.pages())[0] ?? (await browser.context.newPage())
    const c = new Client(name, browser, page, sh)
    await page.addInitScript(HOOKS_SCRIPT)
    await page.evaluate(HOOKS_SCRIPT)
    await page.onConsole((ev) => {
      const p = ev.params as { type?: string; args?: { value?: unknown; description?: string }[] }
      if (p.type === 'error' || p.type === 'assert') c.consoleErrors.push((p.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' ').slice(0, 300))
    })
    await page.onResponse((r) => {
      const u = r.url()
      if (u.startsWith(BASE) && r.status() >= 500) c.httpFailures.push({ url: u.slice(BASE.length), method: '?', status: r.status(), injected: false })
    })
    return c
  }

  async close(): Promise<void> {
    try { await this.sh?.close() } catch {}
    try { await this.browser.close() } catch {}
  }

  get aiAvailable() { return AI_ENABLED }

  // ---------- navigation / DOM (deterministic) ----------

  async goto(path: string): Promise<void> {
    await this.page.goto(path.startsWith('http') ? path : BASE + path, { waitUntil: 'domcontentloaded' })
    await this.page.evaluate(HOOKS_SCRIPT) // idempotent; covers the first load before the init script is live
  }

  async reload(): Promise<void> {
    await this.page.reload({ waitUntil: 'domcontentloaded' })
    this.state.unlocked = false // reload re-locks unless the device is trusted; tests re-assert via markUnlocked
  }

  async text(): Promise<string> {
    try { return await this.page.locator('body').innerText() } catch { return '' }
  }

  async has(text: string): Promise<boolean> {
    return (await this.text()).includes(text)
  }

  /** Poll a deterministic condition. This is waiting, not recovery: no AI, no state changes. */
  async waitFor<T>(what: string, fn: () => Promise<T | false | null | undefined>, timeoutMs = 15_000, intervalMs = 250): Promise<T> {
    const end = Date.now() + timeoutMs
    let last: unknown
    while (Date.now() < end) {
      try {
        const v = await fn()
        if (v) return v
      } catch (e) { last = e }
      await new Promise((r) => setTimeout(r, intervalMs))
    }
    throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}${last ? ` (${(last as Error).message})` : ''}`)
  }

  waitForText(text: string, timeoutMs?: number) { return this.waitFor(`text "${text}"`, () => this.has(text), timeoutMs) }
  waitForGone(text: string, timeoutMs?: number) { return this.waitFor(`text "${text}" to disappear`, async () => !(await this.has(text)), timeoutMs) }

  /** Last match of a CSS selector, waiting for it to exist (tree rows render copies in Pinned/Recent: take the last). */
  async last(selector: string, timeoutMs = 10_000): Promise<Locator> {
    const n = await this.waitFor(`"${selector}"`, async () => (await this.page.locator(selector).count()) || false, timeoutMs)
    return this.page.locator(selector).nth(n - 1)
  }

  /** Click the first match of a selector once it exists (Locator.click alone fails immediately when absent). */
  async click(selector: string, timeoutMs = 10_000): Promise<void> {
    await this.waitFor(`"${selector}"`, async () => (await this.page.locator(selector).count()) > 0, timeoutMs)
    await this.page.locator(selector).first().click()
  }

  /** Find a button/link/etc. by accessible name, retrying until it exists. */
  async byRole(role: Parameters<Page['getByRole']>[0], name: string, timeoutMs = 10_000): Promise<Locator> {
    const loc = this.page.getByRole(role, { name })
    await this.waitFor(`${role} "${name}"`, async () => (await loc.count()) > 0, timeoutMs)
    return loc.first()
  }

  async clickButton(name: string, timeoutMs?: number) { await (await this.byRole('button', name, timeoutMs)).click() }
  async clickText(text: string) { await this.page.getByText(text, { exact: true }).first().click() }

  async press(key: string) { await this.page.keyPress(key) }

  async isDisabled(selectorOrName: string): Promise<boolean> {
    return (await this.page.evaluate(`(() => { const n = ${JSON.stringify(selectorOrName)}; const el = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === n || b.getAttribute('aria-label') === n || b.title === n); return el ? el.disabled : null })()`)) as boolean
  }

  async evalJson<T>(expr: string): Promise<T> {
    return JSON.parse((await this.page.evaluate(`JSON.stringify(${expr})`)) as string) as T
  }

  /** localStorage / IndexedDB helpers used by many gherkins. */
  async setLocal(key: string, value: string) { await this.page.evaluate(`localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`) }
  async getLocal(key: string) { return (await this.page.evaluate(`localStorage.getItem(${JSON.stringify(key)})`)) as string | null }

  /** Hook into `fetch`: "route aborts / responds 500" without stopping the server. */
  async failRequests(match: RegExp | string, opts: { status?: number; mode?: 'abort' | 'status'; method?: string; times?: number } = {}): Promise<void> {
    const rule = { match: match instanceof RegExp ? match.source : match, status: opts.status ?? 500, mode: opts.mode ?? 'status', method: opts.method, times: opts.times ?? -1 }
    await this.page.evaluate(`window.__tnk.faults.push(${JSON.stringify(rule)})`)
  }
  async clearFaults() { await this.page.evaluate('window.__tnk.faults.length = 0') }

  /** Force a sync pass ("online" event) per conventions. */
  async forceSync() { await this.page.evaluate("window.dispatchEvent(new Event('online'))") }

  // ---------- native dialogs ----------

  /** Queue an answer BEFORE the action that opens the dialog. Unqueued dialogs are cancelled and flagged. */
  async expectDialog(d: { type: 'alert' | 'confirm' | 'prompt'; accept?: boolean; text?: string; includes?: string }) {
    await this.page.evaluate(`window.__tnk.queue.push(${JSON.stringify(d)})`)
  }
  async dialogs(): Promise<DialogRecord[]> { return (await this.hooks())?.dialogs ?? [] }
  async hooks(): Promise<{ dialogs: DialogRecord[]; errors: string[]; net: NetRecord[] } | null> {
    try { return JSON.parse((await this.page.evaluate(READ_HOOKS)) as string) } catch { return null }
  }
  async probe(): Promise<DomProbe | null> {
    try { return JSON.parse((await this.page.evaluate(PROBE_SCRIPT)) as string) as DomProbe } catch { return null }
  }

  // ---------- session ----------

  async installSession(acct: Account): Promise<void> {
    this.account = acct
    await this.browser.context.addCookies(acct.cookies.map((c) => ({ name: c.name, value: c.value, url: BASE, httpOnly: true, sameSite: 'Lax' as const })))
  }

  // ---------- AI (Stagehand) ----------

  /** act() with usage accounting. Throws if the model reports failure (act can return success:false without throwing). */
  async act(instruction: string, opts: { recovery?: boolean; variables?: Record<string, string> } = {}): Promise<void> {
    if (!AI_ENABLED) throw new NoAiError('no GEMINI_API_KEY or E2E_AI=0')
    const res = await this.sh.act(instruction, {
      model: { modelName: opts.recovery ? RECOVERY_MODEL : ACT_MODEL, apiKey: GEMINI_API_KEY },
      ...(opts.variables ? { variables: opts.variables } : {}),
      timeout: AI_TIMEOUT_MS,
      cache: AI_CACHE,
    })
    this.account_usage(res.metadata)
    if (!res.data.success) throw new Error(`act failed: ${res.data.message}`)
  }

  private account_usage(m: { usage: { inputTokens: number; outputTokens: number }; cache: { status: string } }) {
    this.usage.calls++
    if (m.cache.status === 'HIT') this.usage.cacheHits++
    this.usage.inputTokens += m.usage.inputTokens
    this.usage.outputTokens += m.usage.outputTokens
  }

  async observe(instruction: string, recovery = true) {
    if (!AI_ENABLED) throw new NoAiError('no GEMINI_API_KEY or E2E_AI=0')
    const res = await this.sh.observe(instruction, { model: { modelName: recovery ? RECOVERY_MODEL : ACT_MODEL, apiKey: GEMINI_API_KEY }, timeout: AI_TIMEOUT_MS })
    this.account_usage(res.metadata)
    return res.data
  }

  async actOn(action: Parameters<Stagehand['act']>[0]): Promise<void> {
    if (!AI_ENABLED) throw new NoAiError('no GEMINI_API_KEY or E2E_AI=0')
    const res = await this.sh.act(action as never, { timeout: AI_TIMEOUT_MS })
    this.account_usage(res.metadata)
    if (!res.data.success) throw new Error(`act(action) failed: ${res.data.message}`)
  }

  /** Read-only AI extraction, e.g. to *discover* a value. Never use it as an assertion. */
  async extract<T>(instruction: string, schema: import('zod').ZodType<T>): Promise<T> {
    if (!AI_ENABLED) throw new NoAiError('no GEMINI_API_KEY or E2E_AI=0')
    const res = await this.sh.extract(instruction, schema, { model: { modelName: ACT_MODEL, apiKey: GEMINI_API_KEY }, timeout: AI_TIMEOUT_MS })
    this.account_usage(res.metadata)
    return res.data as T
  }
}

export { AssertionFailure }
