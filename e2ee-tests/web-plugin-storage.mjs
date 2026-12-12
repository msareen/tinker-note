// Plugin storage in a real browser (Playwright, headless Chrome) against a THROWAWAY server, on the
// encrypted vault a password account gets at registration. Checks that what a plugin stores reaches
// the disk as an envelope (never the value), survives a reload + unlock, is refused without the
// `storage` permission, is logged by path only, and leaves the notes tree alone.
//
//   env ORGANIZER_DIR=/tmp/ps-vault NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=test-secret-0123456789abcdef \
//       ADMIN_EMAIL=tester@example.com bun run dev --port 3097 &
//   E2E_SERVER=http://localhost:3097 E2E_ORGANIZER=/tmp/ps-vault node e2ee-tests/web-plugin-storage.mjs
//
// Reuses the account `web-ribbon.mjs` creates (tester@example.com), or makes it. Dev server only
// (it registers plugins through the `window.__tinkerPlugins` hook, absent from production).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(new URL('../desktop/package.json', import.meta.url))
const { chromium } = require('playwright-core')

const BASE = process.env.E2E_SERVER
const ORG = process.env.E2E_ORGANIZER
if (!BASE || !ORG) { console.error('set E2E_SERVER and E2E_ORGANIZER'); process.exit(2) }
const EMAIL = 'tester@example.com'
const PASSWORD = 'correct horse battery staple'
const SECRET = 'hunter2-plugin-secret'

let failed = 0
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  [${extra}]` : ''}`)
  if (!ok) failed++
}

const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }), headless: true })
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
const problems = []
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))

async function unlockIfAsked() {
  const field = page.locator('input[placeholder="Vault Password"]')
  // The gate renders a moment after the reload: wait for it (or for the app, if it opened unlocked).
  await Promise.race([field.waitFor({ timeout: 30000 }), page.waitForSelector('aside[data-sidebar]', { timeout: 30000 })]).catch(() => {})
  if (await field.count()) {
    await field.fill(PASSWORD)
    await page.getByRole('button', { name: 'Unlock' }).click()
  }
  await page.waitForSelector('aside[data-sidebar]', { timeout: 60000 })
  await page.waitForTimeout(1000)
}

async function registerPlugins() {
  await page.evaluate(async () => {
    window.__stor = {}
    const { registerPlugin } = window.__tinkerPlugins
    const mk = (id, permissions) => ({
      manifest: { id, name: id, version: '1.0.0', apiVersion: 1, permissions },
      activate(ctx) { window.__stor[id] = ctx.storage },
    })
    await registerPlugin(mk('stor-yes', ['storage']))
    await registerPlugin(mk('stor-no'))
  })
}
const call = (id, method, ...args) =>
  page.evaluate(async ([id, method, args]) => {
    try { return { ok: true, value: await window.__stor[id][method](...args) } }
    catch (e) { return { ok: false, code: e.code, message: String(e.message) } }
  }, [id, method, args])

try {
  const usersFile = path.join(ORG, '.users.json')
  const exists = fs.existsSync(usersFile) && JSON.parse(fs.readFileSync(usersFile, 'utf8')).some((u) => u.email === EMAIL)
  if (!exists) {
    await page.goto(`${BASE}/register`)
    await page.fill('input[name=username]', EMAIL)
    const t = page.locator('input[type=text]')
    await t.nth(0).fill('Plugin Tester')
    await t.nth(1).fill('plugintester')
    await page.fill('input[name=new-password]', PASSWORD)
    await page.fill('input[name=new-password-confirm]', PASSWORD)
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForTimeout(9000)
  }
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
  const me = users.find((u) => u.email === EMAIL)
  me.approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))
  const vaultDir = path.join(ORG, me.folderName)

  await page.goto(`${BASE}/login`)
  await page.fill('input[type=email], input[name=username]', EMAIL)
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/editor/, { timeout: 60000 })
  await page.waitForSelector('aside[data-sidebar]', { timeout: 60000 })
  await page.waitForTimeout(1500)
  check('the account has an encrypted vault', fs.existsSync(path.join(vaultDir, '.vault.json')))

  await registerPlugins()
  fs.rmSync(path.join(vaultDir, '.plugin-data'), { recursive: true, force: true })

  const set = await call('stor-yes', 'set', 'list', { secret: SECRET, n: 3 })
  check('a plugin with the permission can store a value', set.ok, JSON.stringify(set))
  const got = await call('stor-yes', 'get', 'list')
  check('…and read it back', got.ok && got.value.secret === SECRET && got.value.n === 3, JSON.stringify(got))

  const file = path.join(vaultDir, '.plugin-data', 'stor-yes', 'list.json')
  const onDisk = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  check('on disk it is an envelope, and the value is nowhere in it', onDisk.startsWith('---\ntnk:') && !onDisk.includes(SECRET), onDisk.slice(0, 80))
  check('keys() lists it', JSON.stringify((await call('stor-yes', 'keys')).value) === JSON.stringify(['list']))

  const denied = await call('stor-no', 'set', 'k', 1)
  check('a plugin without the permission is refused', !denied.ok && denied.code === 'permission', JSON.stringify(denied))
  check('…and nothing was written for it', !fs.existsSync(path.join(vaultDir, '.plugin-data', 'stor-no')))

  const bad = await call('stor-yes', 'set', '../escape', 1)
  check('a key that could escape its folder is rejected', !bad.ok && bad.code === 'invalid', JSON.stringify(bad))

  const audit = fs.readFileSync(path.join(vaultDir, '.audit.json'), 'utf8')
  check('the write is in the activity log by path, not content', audit.includes('plugin-data-write') && audit.includes('.plugin-data/stor-yes/list.json') && !audit.includes(SECRET))

  const tree = await page.evaluate(async () => (await fetch('/api/files?invalidate=1', { cache: 'no-store' })).text())
  check('plugin data does not appear in the file tree', !tree.includes('.plugin-data') && !tree.includes('stor-yes'))

  // The vault re-locks on reload: the value must still decrypt after unlocking again.
  await page.reload()
  await unlockIfAsked()
  await registerPlugins()
  const again = await call('stor-yes', 'get', 'list')
  check('after a reload and unlock the value decrypts again', again.ok && again.value?.secret === SECRET, JSON.stringify(again))

  const removed = await call('stor-yes', 'delete', 'list')
  check('delete removes it', removed.ok && !fs.existsSync(file) && (await call('stor-yes', 'get', 'list')).value === undefined)

  check('no uncaught page errors', problems.length === 0, problems.join(' | '))
} catch (e) {
  failed++
  console.log('FAIL  script error:', e.message)
} finally {
  await browser.close()
}
console.log(failed ? `\n${failed} check(s) failed` : 'ALL PASSED')
process.exit(failed ? 1 : 0)
