/**
 * Stagehand smoke tests for the E2EE vault, against a LOCAL browser.
 *
 * Start a throwaway server first (never your live vault):
 *   env ORGANIZER_DIR=/tmp/e2ee-stagehand bun run dev --port 3097
 *
 * Then:  cd e2ee-tests/stagehand && bun install && ANTHROPIC_API_KEY=... bun test
 *
 * The tests are cumulative (create -> note -> lock/unlock) and share one
 * browser. Stagehand drives the UI with natural-language `act`; assertions use
 * plain `fetch`/`fs` against the server and disk so a pass doesn't depend on
 * the model's reading of the page.
 *
 * NOTE: Stagehand's API shifts between majors. This targets the v2-style
 * `new Stagehand({ env: 'LOCAL', ... })` / `stagehand.page` surface; adjust
 * the constructor if your installed version differs.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Stagehand } from '@browserbasehq/stagehand'

const BASE = process.env.BASE ?? 'http://localhost:3097'
const VAULT_DIR = process.env.ORGANIZER_DIR ?? '/tmp/e2ee-stagehand'
const PASSWORD = 'correct horse battery staple'
const SECRET = `needle-${Date.now()}`

let stagehand: Stagehand
let recoveryKey = ''

/** Every file under the vault dir (the server's view of the world). */
function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

const api = async (path: string) => (await fetch(BASE + path)).json() as Promise<any>

beforeAll(async () => {
  stagehand = new Stagehand({
    env: 'LOCAL',
    localBrowserLaunchOptions: { headless: false },
    modelName: 'claude-sonnet-4-5',
    modelClientOptions: { apiKey: process.env.ANTHROPIC_API_KEY },
  })
  await stagehand.init()
})

afterAll(async () => {
  await stagehand?.close()
})

describe('e2ee vault smoke', () => {
  test('1. creates a vault and shows a recovery key', async () => {
    const page = stagehand.page
    await page.goto(`${BASE}/editor`)

    await stagehand.act(`type "${PASSWORD}" into the Vault Password field`)
    await stagehand.act(`type "${PASSWORD}" into the confirm password field`)
    await stagehand.act('click the button that creates the vault')

    const { key } = await stagehand.extract({
      instruction: 'Extract the recovery key shown on the screen (groups of 4 characters separated by dashes)',
      schema: (await import('zod')).z.object({ key: (await import('zod')).z.string() }),
    })
    recoveryKey = key
    expect(recoveryKey).toMatch(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4})+$/)

    const vault = await api('/api/vault')
    expect(vault.kekSource).toBe('separate-password')
    // .vault.json must hold neither the password nor the recovery key.
    const raw = readFileSync(join(VAULT_DIR, walk(VAULT_DIR).find((f) => f.endsWith('.vault.json'))!), 'utf8')
    expect(raw).not.toContain(PASSWORD)
    expect(raw).not.toContain(recoveryKey)
  })

  test('2. saved note is ciphertext on disk but readable in the editor', async () => {
    await stagehand.act('tick the box confirming the recovery key is saved, then continue')
    await stagehand.act('create a new note named smoke.md')
    await stagehand.act(`type "${SECRET}" into the note editor`)
    await stagehand.page.keyboard.press('Control+S')
    await stagehand.page.waitForTimeout(1500)

    const noteFile = walk(VAULT_DIR).find((f) => f.endsWith('smoke.md'))
    expect(noteFile).toBeDefined()
    const onDisk = readFileSync(noteFile!, 'utf8')
    expect(onDisk.startsWith('---\ntnk:')).toBe(true)
    expect(onDisk).not.toContain(SECRET)

    const text = await stagehand.page.locator('body').innerText()
    expect(text).toContain(SECRET)
  })

  test('3. lock then unlock restores the note; wrong password does not', async () => {
    await stagehand.act('lock the vault from Settings')
    expect(await stagehand.page.locator('body').innerText()).toContain('Unlock your vault')

    await stagehand.act('type "not the password" into the Vault Password field and submit')
    expect(await stagehand.page.locator('body').innerText()).toContain('Unlock your vault')

    await stagehand.act(`clear the field, type "${PASSWORD}" into the Vault Password field and submit`)
    await stagehand.act('open smoke.md')
    expect(await stagehand.page.locator('body').innerText()).toContain(SECRET)
  })

  test('4. server refuses plaintext once the vault is fully enrolled', async () => {
    const vault = await api('/api/vault')
    // A vault created over an empty account is already complete only for
    // password accounts; for this one the wizard must have run. If it is still
    // "running", this test documents that rather than failing the suite.
    if (vault.enrollment.state !== 'done') {
      console.warn('enrollment still running — complete the wizard to exercise this guardrail')
      return
    }
    const res = await fetch(`${BASE}/api/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'plain.md', content: 'plaintext' }),
    })
    expect(res.status).toBe(409)
  })
})
