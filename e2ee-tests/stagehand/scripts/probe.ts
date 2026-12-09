/**
 * Keyless environment probe: proves the v4 browser API, the init-script hooks and the account recipes
 * work on this machine, with NO model calls. Starts its own throwaway server on :3097 if none is running.
 *   E2E_AI=0 bun run e2e:probe
 */
import { Client } from '../lib/client.ts'
import { registerPasswordAccount, signInApi } from '../lib/accounts.ts'
import { UI } from '../lib/constants.ts'
import { runtime } from '../lib/runtime.ts'
import { TestServer } from '../lib/server.ts'

const server = new TestServer()
const own = !(await server.isUp())
if (own) await server.start()
runtime.server = server
let c!: Client
let ok = true
const say = (name: string, pass: boolean, extra = '') => { ok &&= pass; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name} ${extra}`) }
try {
  const acct = await registerPasswordAccount()
  await signInApi(acct)
  c = await Client.open('probe', { headless: true })
  await c.installSession(acct)
  await c.goto('/editor')
  await c.waitFor('lock screen', async () => (await c.probe())?.lockScreen, 60_000)
  say('session cookie accepted, lock gate shown', true, JSON.stringify(await c.probe()))
  await c.page.locator('input[type="password"]').first().fill(acct.vaultPassword)
  await c.clickButton(UI.unlockButton)
  await c.waitFor('unlocked', async () => !(await c.has(UI.unlockHeading)), 60_000)
  say('unlock via deterministic steps', true)
  await c.expectDialog({ type: 'prompt', text: 'hello' })
  const answer = await c.page.evaluate("window.prompt('New name:')")
  say('dialog stub answers a queued prompt', answer === 'hello')
  const unexpected = await c.page.evaluate("window.confirm('Delete?')")
  const log = await c.dialogs()
  say('unqueued confirm is cancelled and flagged unexpected', unexpected === false && log.at(-1)?.expected === false)
  await c.failRequests(/api\/files/, { status: 500, times: 1 })
  const status = await c.page.evaluate("fetch('/api/files').then(r => r.status)")
  say('fetch fault injection', status === 500)
  await c.press('Escape')
  say('keyPress works', true)
  console.log('probe state:', JSON.stringify(await c.probe()))
} catch (e) {
  say('probe crashed', false, String((e as Error).stack ?? e))
} finally {
  await c?.close?.()
  if (own) await server.stop()
}
process.exit(ok ? 0 : 1)
