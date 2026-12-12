// The plugin marketplace in a real browser (Playwright, headless Chrome) against a THROWAWAY server,
// on the encrypted vault a password account gets at registration.
//
//   env ORGANIZER_DIR=/tmp/mp-vault NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=test-secret-0123456789abcdef \
//       ADMIN_EMAIL=tester@example.com bun run dev --port 3097 &
//   E2E_SERVER=http://localhost:3097 E2E_ORGANIZER=/tmp/mp-vault node e2ee-tests/web-marketplace.mjs
//
// Dev server only (it registers test plugins through `window.__tinkerPlugins`). Optional:
// SHOTS=<dir> for screenshots, CHROME=<path> if Chrome is not on the default path.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(new URL('../desktop/package.json', import.meta.url))
const { chromium } = require('playwright-core')

const BASE = process.env.E2E_SERVER
const ORG = process.env.E2E_ORGANIZER
if (!BASE || !ORG) { console.error('set E2E_SERVER and E2E_ORGANIZER'); process.exit(2) }
const SHOTS = process.env.SHOTS
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
const EMAIL = 'tester@example.com'
const PASSWORD = 'correct horse battery staple'

let failed = 0
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  [${extra}]` : ''}`)
  if (!ok) failed++
}

const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }), headless: true })
const problems = []

async function newSession() {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  await page.goto(`${BASE}/login`)
  await page.fill('input[type=email], input[name=username]', EMAIL)
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/editor/, { timeout: 60000 })
  await page.waitForSelector('aside[data-sidebar]', { timeout: 60000 })
  await page.waitForTimeout(1500)
  return page
}

// Two test plugins: one on by default, one that must be installed (and asks for `storage`).
async function registerTestPlugins(page) {
  await page.evaluate(async () => {
    window.__stor = {}
    const { registerPlugin } = window.__tinkerPlugins
    const mk = (id, name, extra) => ({
      manifest: { id, name, version: '2.1.0', apiVersion: 1, description: `${name} for the e2e`, ...extra },
      activate(ctx) {
        window.__stor[id] = ctx.storage
        ctx.views.add({ id: 'main', title: name, location: 'sidebar', content: { kind: 'react', render: () => `${name} VIEW` } })
        ctx.ribbon.add({ id: 'btn', icon: 'bell', title: name, view: 'main' })
      },
    })
    await registerPlugin(mk('mp-default-on', 'Default On'))
    await registerPlugin(mk('mp-opt-in', 'Opt In', { defaultEnabled: false, permissions: ['storage'], author: 'Test Author' }))
  })
}

const ribbon = (page) => page.$$eval('[data-ribbon-item]', (els) => els.map((e) => e.getAttribute('data-ribbon-item')))
const card = (page, id) => page.getByTestId(`plugin-card-${id}`)
const state = (page, id) => card(page, id).getAttribute('data-state')
const appState = (vaultDir) => JSON.parse(fs.readFileSync(path.join(vaultDir, '.app-state.json'), 'utf8'))
const call = (page, id, method, ...args) =>
  page.evaluate(async ([id, method, args]) => {
    try { return { ok: true, value: await window.__stor[id][method](...args) } } catch (e) { return { ok: false, code: e.code } }
  }, [id, method, args])

try {
  const usersFile = path.join(ORG, '.users.json')
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
  const me = users.find((u) => u.email === EMAIL)
  if (!me) throw new Error('run web-ribbon.mjs first (it creates tester@example.com)')
  me.approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))
  const vaultDir = path.join(ORG, me.folderName)
  // A clean slate: no remembered choices, no plugin data.
  const stateFile = path.join(vaultDir, '.app-state.json')
  if (fs.existsSync(stateFile)) { const s = appState(vaultDir); delete s.plugins; fs.writeFileSync(stateFile, JSON.stringify(s, null, 2)) }
  fs.rmSync(path.join(vaultDir, '.plugin-data'), { recursive: true, force: true })

  const page = await newSession()
  await registerTestPlugins(page)

  // ── the entry point ────────────────────────────────────────────────────
  const bottom = await page.locator('[data-ribbon-item="plugins.marketplace"]')
  check('a Plugins button sits in the ribbon', (await bottom.count()) === 1)
  check('…in the bottom group, after every view button', (await ribbon(page)).at(-1) === 'plugins.marketplace', JSON.stringify(await ribbon(page)))
  check('a plugin that defaults to off is not running (no ribbon button)', !(await ribbon(page)).includes('mp-opt-in.btn'))
  check('a default-on plugin is running', (await ribbon(page)).includes('mp-default-on.btn'))

  await bottom.click()
  await page.getByTestId('marketplace').waitFor({ timeout: 10000 })
  check('clicking it opens the marketplace over the editor area', await page.getByTestId('marketplace').isVisible())
  check('…and the button shows as pressed', (await bottom.getAttribute('aria-pressed')) === 'true')
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'marketplace.png') })

  // ── what the cards say ─────────────────────────────────────────────────
  check('core plugins are listed as always on, with no buttons', (await card(page, 'explorer').count()) === 1 && (await card(page, 'explorer').locator('button').count()) === 0)
  check('the opt-in plugin is "Not installed" and offers Install', (await state(page, 'mp-opt-in')) === 'removed' && (await page.getByTestId('plugin-action-mp-opt-in-install').count()) === 1)
  check('its card shows version, author and the permission it asks for', (await card(page, 'mp-opt-in').innerText()).includes('v2.1.0') && (await card(page, 'mp-opt-in').innerText()).includes('Test Author') && (await card(page, 'mp-opt-in').innerText()).includes('encrypted when your vault is'))
  check('the default-on plugin is installed and offers Disable and Remove', (await state(page, 'mp-default-on')) === 'enabled' && (await page.getByTestId('plugin-action-mp-default-on-disable').count()) === 1 && (await page.getByTestId('plugin-action-mp-default-on-remove').count()) === 1)

  // ── search ─────────────────────────────────────────────────────────────
  await page.getByTestId('marketplace-search').fill('opt in')
  check('search narrows the list', (await card(page, 'mp-opt-in').count()) === 1 && (await card(page, 'mp-default-on').count()) === 0)
  await page.getByTestId('marketplace-search').fill('zzzz-nothing')
  check('and says so when nothing matches', await page.getByTestId('marketplace-empty').isVisible())
  await page.getByTestId('marketplace-search').fill('')

  // ── install: the permission dialog comes first ─────────────────────────
  await page.getByTestId('plugin-action-mp-opt-in-install').click()
  await page.getByTestId('plugin-install-dialog').waitFor({ timeout: 5000 })
  check('installing shows what the plugin may do', await page.getByTestId('permission-storage').isVisible())
  await page.getByTestId('plugin-install-cancel').click()
  check('cancelling installs nothing', (await state(page, 'mp-opt-in')) === 'removed' && !(await ribbon(page)).includes('mp-opt-in.btn'))
  check('…and records nothing', !fs.existsSync(stateFile) || !appState(vaultDir).plugins?.['mp-opt-in'])

  await page.getByTestId('plugin-action-mp-opt-in-install').click()
  await page.getByTestId('plugin-install-confirm').click()
  await page.waitForSelector('[data-testid="plugin-card-mp-opt-in"][data-state="enabled"]', { timeout: 10000 })
  check('confirming installs it: it starts and its ribbon button appears', (await ribbon(page)).includes('mp-opt-in.btn'))
  check('the choice is saved in the vault', appState(vaultDir).plugins?.['mp-opt-in'] === 'enabled')

  // The plugin works, and stores data in the vault (encrypted).
  const set = await call(page, 'mp-opt-in', 'set', 'k', { hello: 'world' })
  check('an installed plugin can use its storage', set.ok)

  // ── disable keeps the data; enable brings it back ──────────────────────
  await page.getByTestId('plugin-action-mp-opt-in-disable').click()
  await page.waitForSelector('[data-testid="plugin-card-mp-opt-in"][data-state="disabled"]', { timeout: 10000 })
  check('Disable stops it (ribbon button gone) but keeps it installed', !(await ribbon(page)).includes('mp-opt-in.btn') && (await page.getByTestId('plugin-action-mp-opt-in-enable').count()) === 1)
  check('…and keeps its data', fs.existsSync(path.join(vaultDir, '.plugin-data', 'mp-opt-in', 'k.json')))
  check('the choice is saved', appState(vaultDir).plugins?.['mp-opt-in'] === 'disabled')
  await page.getByTestId('plugin-action-mp-opt-in-enable').click()
  await page.waitForSelector('[data-testid="plugin-card-mp-opt-in"][data-state="enabled"]', { timeout: 10000 })
  check('Enable starts it again, with no permission prompt', (await ribbon(page)).includes('mp-opt-in.btn') && (await page.getByTestId('plugin-install-dialog').count()) === 0)

  // ── remove: keep data (default), then delete it ────────────────────────
  await page.getByTestId('plugin-action-mp-opt-in-remove').click()
  await page.getByTestId('plugin-remove-dialog').waitFor({ timeout: 5000 })
  check('Remove offers to delete the data, off by default', !(await page.getByTestId('plugin-remove-delete-data').isChecked()))
  await page.getByTestId('plugin-remove-confirm').click()
  await page.waitForSelector('[data-testid="plugin-card-mp-opt-in"][data-state="removed"]', { timeout: 10000 })
  check('removed: not running, offers Install again', !(await ribbon(page)).includes('mp-opt-in.btn') && (await page.getByTestId('plugin-action-mp-opt-in-install').count()) === 1)
  check('removing without ticking the box keeps the data', fs.existsSync(path.join(vaultDir, '.plugin-data', 'mp-opt-in', 'k.json')))

  await page.getByTestId('plugin-action-mp-opt-in-install').click()
  await page.getByTestId('plugin-install-confirm').click()
  await page.waitForSelector('[data-testid="plugin-card-mp-opt-in"][data-state="enabled"]', { timeout: 10000 })
  const again = await call(page, 'mp-opt-in', 'get', 'k')
  check('reinstalling finds the kept data', again.ok && again.value?.hello === 'world', JSON.stringify(again))
  await page.getByTestId('plugin-action-mp-opt-in-remove').click()
  await page.getByTestId('plugin-remove-delete-data').check()
  await page.getByTestId('plugin-remove-confirm').click()
  await page.waitForSelector('[data-testid="plugin-card-mp-opt-in"][data-state="removed"]', { timeout: 10000 })
  await page.waitForTimeout(500)
  check('removing with the box ticked deletes its data', !fs.existsSync(path.join(vaultDir, '.plugin-data', 'mp-opt-in')))

  // ── a bad network answer is reported, not swallowed ─────────────────────
  await page.route('**/api/app-state/plugins', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }) : r.continue()))
  await page.getByTestId('plugin-action-mp-opt-in-install').click()
  await page.getByTestId('plugin-install-confirm').click()
  await page.getByTestId('marketplace-error').waitFor({ timeout: 5000 })
  check('a refused save shows an error and changes nothing', (await state(page, 'mp-opt-in')) === 'removed' && !(await ribbon(page)).includes('mp-opt-in.btn'))
  await page.unroute('**/api/app-state/plugins')

  // ── close ──────────────────────────────────────────────────────────────
  await page.keyboard.press('Escape')
  await page.getByTestId('marketplace').waitFor({ state: 'detached', timeout: 5000 })
  check('Escape closes the page', true)
  await bottom.click()
  await page.getByTestId('marketplace').waitFor({ timeout: 5000 })
  await page.getByTestId('marketplace-close').click()
  check('the close button closes it, and the ribbon button is no longer pressed', (await page.getByTestId('marketplace').count()) === 0 && (await bottom.getAttribute('aria-pressed')) === 'false')

  // ── the choices follow the vault: a reload, and a second device ────────
  await page.getByTestId('activity-ribbon').waitFor()
  await bottom.click()
  await page.getByTestId('plugin-action-mp-opt-in-install').click()
  await page.getByTestId('plugin-install-confirm').click()
  await page.waitForSelector('[data-testid="plugin-card-mp-opt-in"][data-state="enabled"]', { timeout: 10000 })
  await page.getByTestId('plugin-action-mp-default-on-disable').click()
  await page.waitForSelector('[data-testid="plugin-card-mp-default-on"][data-state="disabled"]', { timeout: 10000 })

  const second = await newSession() // a fresh browser profile: no local cache at all
  await registerTestPlugins(second)
  await second.waitForTimeout(1500)
  const r2 = await ribbon(second)
  check('on a second device the same plugins are on and off', r2.includes('mp-opt-in.btn') && !r2.includes('mp-default-on.btn'), JSON.stringify(r2))
  await second.locator('[data-ribbon-item="plugins.marketplace"]').click()
  await second.getByTestId('marketplace').waitFor({ timeout: 5000 })
  check('…and its marketplace shows the same states', (await state(second, 'mp-opt-in')) === 'enabled' && (await state(second, 'mp-default-on')) === 'disabled')

  // Tidy up so a rerun starts clean.
  const s = appState(vaultDir); delete s.plugins; fs.writeFileSync(stateFile, JSON.stringify(s, null, 2))
  fs.rmSync(path.join(vaultDir, '.plugin-data'), { recursive: true, force: true })

  check('no uncaught page errors', problems.length === 0, problems.join(' | '))
} catch (e) {
  failed++
  console.log('FAIL  script error:', e.message)
} finally {
  await browser.close()
}
console.log(failed ? `\n${failed} check(s) failed` : 'ALL PASSED')
process.exit(failed ? 1 : 0)
