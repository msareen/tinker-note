// Web ribbon + plugin registry in a real browser (Playwright, headless Chrome), against a THROWAWAY server.
//
//   rm -rf /tmp/ribbon-vault && mkdir -p /tmp/ribbon-vault
//   env ORGANIZER_DIR=/tmp/ribbon-vault NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=test-secret-0123456789abcdef \
//       ADMIN_EMAIL=tester@example.com bun run dev --port 3097 &
//   E2E_SERVER=http://localhost:3097 E2E_ORGANIZER=/tmp/ribbon-vault node e2ee-tests/web-ribbon.mjs
//
// It registers (or reuses) tester@example.com, approves it in .users.json, signs in, and checks: the
// ribbon at desktop width, collapse/expand, view switching, drag + keyboard reorder, saved order across
// a reload (the encrypted vault is unlocked again), a disabled plugin keeping its place, and no ribbon
// below 1024px. Needs a dev server (it uses the `window.__tinkerPlugins` hook, absent from production).
// Optional: SHOTS=<dir> to write screenshots, CHROME=<path to chrome> if Chrome is not on the default path.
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

const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
  headless: true,
})
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
const page = await ctx.newPage()
const problems = []
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
page.on('console', (m) => {
  if (m.type() === 'error' || /Cannot update a component|Maximum update depth/.test(m.text())) problems.push(`console.${m.type()}: ${m.text().slice(0, 200)}`)
})

// The Plugins button (marketplace) is always there; it is covered by web-marketplace.mjs, so the order checks leave it out.
const order = () => page.$$eval('[data-ribbon-item]', (els) => els.map((e) => e.getAttribute('data-ribbon-item')).filter((id) => id !== 'plugins.marketplace'))
const shot = (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`) })

async function registerTestPlugins() {
  // Built-in plugins with ribbon buttons (Todos) would sit among the test icons; this test is about its own.
  await page.evaluate(() => window.__tinkerPlugins.setPluginEnabled('todo', false))
  await page.evaluate(async () => {
    const { registerPlugin } = window.__tinkerPlugins
    const mk = (id, icon, group, label) => ({
      manifest: { id, name: id, version: '1.0.0', apiVersion: 1 },
      activate(ctx) {
        ctx.views.add({ id: 'main', title: id, location: 'sidebar', content: { kind: 'react', render: () => label } })
        ctx.ribbon.add({ id: 'btn', icon, title: id, view: 'main', group })
      },
    })
    await registerPlugin(mk('alpha', 'tasks', 'top', 'ALPHA VIEW'))
    await registerPlugin(mk('beta', 'bell', 'top', 'BETA VIEW'))
    await registerPlugin(mk('gamma', 'settings', 'bottom', 'GAMMA VIEW'))
  })
}

async function drag(fromId, toId) {
  const a = await page.locator(`[data-ribbon-item="${fromId}"]`).boundingBox()
  const b = await page.locator(`[data-ribbon-item="${toId}"]`).boundingBox()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + (b.y < a.y ? -8 : 8), { steps: 4 })
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(150)
}

try {
  // ── register + approve + sign in ────────────────────────────────────────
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
  check('test account was created', !!me)
  me.approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))

  await page.goto(`${BASE}/login`)
  await page.fill('input[type=email], input[name=username]', EMAIL)
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/editor/, { timeout: 60000 })
  await page.waitForSelector('aside[data-sidebar]', { timeout: 60000 })
  await page.waitForTimeout(1500)

  // Built-in plugins with ribbon buttons (Todos) would sit among the test icons; this test is about its own.
  await page.evaluate(() => window.__tinkerPlugins.setPluginEnabled('todo', false))
  await page.waitForTimeout(200)

  // ── the ribbon on the web at desktop width ──────────────────────────────
  check('ribbon is shown on the web at 1400px', await page.getByTestId('activity-ribbon').isVisible())
  check('the Plugins button is in the bottom group', (await page.$$eval('[data-ribbon-item]', (els) => els.map((e) => e.getAttribute('data-ribbon-item')))).at(-1) === 'plugins.marketplace')
  check('Explorer is the only item at first', JSON.stringify(await order()) === JSON.stringify(['explorer.files']), JSON.stringify(await order()))
  check('Explorer is pressed and the sidebar shows the file tree', (await page.getByTestId('activity-files').getAttribute('aria-pressed')) === 'true' &&
    (await page.locator('aside[data-sidebar] [data-sidebar-view="explorer.files"]').count()) === 1)
  check('the sidebar still carries its AI dock / tree content', (await page.locator('aside[data-sidebar]').innerText()).length > 0)
  await shot('01-web-ribbon')

  // ── collapse / expand by clicking the active icon ───────────────────────
  await page.getByTestId('activity-files').click()
  await page.waitForTimeout(200)
  check('clicking the active icon collapses the sidebar', !(await page.locator('aside[data-sidebar]').isVisible()))
  check('…and the icon is no longer pressed', (await page.getByTestId('activity-files').getAttribute('aria-pressed')) === 'false')
  await page.getByTestId('activity-files').click()
  await page.waitForTimeout(200)
  check('clicking again expands it', await page.locator('aside[data-sidebar]').isVisible())

  // ── extra plugins: switching views, groups ──────────────────────────────
  await registerTestPlugins()
  await page.waitForTimeout(300)
  check('plugins appear in the ribbon (top by id, bottom in its own group)', JSON.stringify(await order()) === JSON.stringify(['explorer.files', 'alpha.btn', 'beta.btn', 'gamma.btn']), JSON.stringify(await order()))
  await page.locator('[data-ribbon-item="alpha.btn"]').click()
  await page.waitForTimeout(200)
  check('clicking a plugin icon shows its view in the sidebar', (await page.locator('aside[data-sidebar]').innerText()).includes('ALPHA VIEW'))
  check('…and it is the pressed one', (await page.locator('[data-ribbon-item="alpha.btn"]').getAttribute('aria-pressed')) === 'true' &&
    (await page.getByTestId('activity-files').getAttribute('aria-pressed')) === 'false')
  await page.getByTestId('activity-files').click()
  await page.waitForTimeout(200)
  check('clicking Explorer brings the tree back', (await page.locator('aside[data-sidebar] [data-sidebar-view="explorer.files"]').count()) === 1)
  await shot('02-plugins')

  // ── drag to reorder ─────────────────────────────────────────────────────
  const sidebarBefore = await page.locator('aside[data-sidebar]').isVisible()
  await drag('beta.btn', 'explorer.files')
  check('dragging beta onto Explorer moves it to the top', JSON.stringify(await order()) === JSON.stringify(['beta.btn', 'explorer.files', 'alpha.btn', 'gamma.btn']), JSON.stringify(await order()))
  check('a drag does not count as a click (sidebar unchanged)', (await page.locator('aside[data-sidebar]').isVisible()) === sidebarBefore &&
    (await page.locator('aside[data-sidebar] [data-sidebar-view="explorer.files"]').count()) === 1)
  const saved = await page.evaluate(() => localStorage.getItem('ribbon-order'))
  check('the new order is saved', !!saved && JSON.parse(saved).indexOf('beta.btn') < JSON.parse(saved).indexOf('explorer.files'), String(saved))

  await drag('alpha.btn', 'gamma.btn')
  check('a top icon cannot be dropped into the bottom group', JSON.stringify(await order()) === JSON.stringify(['beta.btn', 'explorer.files', 'alpha.btn', 'gamma.btn']), JSON.stringify(await order()))

  // ── keyboard ────────────────────────────────────────────────────────────
  await page.locator('[data-ribbon-item="alpha.btn"]').focus()
  await page.keyboard.press('Alt+ArrowUp')
  await page.waitForTimeout(100)
  check('Alt+ArrowUp moves the focused icon up one place', JSON.stringify(await order()) === JSON.stringify(['beta.btn', 'alpha.btn', 'explorer.files', 'gamma.btn']), JSON.stringify(await order()))
  await page.keyboard.press('Alt+ArrowDown')
  await page.waitForTimeout(100)
  check('Alt+ArrowDown moves it back', JSON.stringify(await order()) === JSON.stringify(['beta.btn', 'explorer.files', 'alpha.btn', 'gamma.btn']), JSON.stringify(await order()))
  await shot('03-reordered')

  // ── disabling a plugin and restoring it keeps its place ────────────────
  await page.evaluate(() => window.__tinkerPlugins.setPluginEnabled('beta', false))
  await page.waitForTimeout(150)
  check('disabling a plugin removes its icon', JSON.stringify(await order()) === JSON.stringify(['explorer.files', 'alpha.btn', 'gamma.btn']), JSON.stringify(await order()))
  await page.evaluate(() => window.__tinkerPlugins.setPluginEnabled('beta', true))
  await page.waitForTimeout(150)
  check('re-enabling puts it back where the user had it', JSON.stringify(await order()) === JSON.stringify(['beta.btn', 'explorer.files', 'alpha.btn', 'gamma.btn']), JSON.stringify(await order()))

  // ── persistence across a reload ─────────────────────────────────────────
  await page.reload()
  await page.fill('input[placeholder="Vault Password"]', PASSWORD)
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.waitForSelector('aside[data-sidebar]', { timeout: 60000 })
  await page.waitForTimeout(2500)
  await registerTestPlugins()
  await page.waitForTimeout(300)
  check('the saved order survives a reload', JSON.stringify(await order()) === JSON.stringify(['beta.btn', 'explorer.files', 'alpha.btn', 'gamma.btn']), JSON.stringify(await order()))

  // ── bottom panel views and command shortcuts ───────────────────────────
  await page.evaluate(async () => {
    window.__shortcutRan = 0
    await window.__tinkerPlugins.registerPlugin({
      manifest: { id: 'delta', name: 'delta', version: '1.0.0', apiVersion: 1 },
      activate(ctx) {
        ctx.views.add({ id: 'panel', title: 'Delta', location: 'bottom', content: { kind: 'react', render: () => 'DELTA PANEL' } })
        ctx.ribbon.add({ id: 'btn', icon: 'terminal', title: 'Delta', view: 'panel' })
        ctx.commands.add({ id: 'ping', title: 'Ping', shortcut: 'Ctrl+Alt+J', run: () => { window.__shortcutRan++ } })
      },
    })
  })
  await page.waitForTimeout(200)
  check('no bottom panel until a bottom view is opened', (await page.getByTestId('bottom-panel').count()) === 0)
  await page.locator('[data-ribbon-item="delta.btn"]').click()
  await page.waitForTimeout(150)
  check('a ribbon button for a bottom view opens the shared panel under the editor', (await page.getByTestId('bottom-panel').isVisible()) &&
    (await page.getByTestId('bottom-panel').innerText()).includes('DELTA PANEL'))
  check('…and the button is pressed while the sidebar view stays as it was', (await page.locator('[data-ribbon-item="delta.btn"]').getAttribute('aria-pressed')) === 'true' && await page.locator('aside[data-sidebar]').isVisible())
  const grip = await page.getByTestId('bottom-panel-resize').boundingBox()
  const before = (await page.getByTestId('bottom-panel').boundingBox()).height
  await page.mouse.move(grip.x + 60, grip.y + 3)
  await page.mouse.down()
  await page.mouse.move(grip.x + 60, grip.y - 80, { steps: 6 })
  await page.mouse.up()
  const after = (await page.getByTestId('bottom-panel').boundingBox()).height
  check('the panel can be resized by dragging its top edge', after > before + 50, `${before} -> ${after}`)
  await shot('05-bottom-panel')
  await page.locator('[data-ribbon-item="delta.btn"]').click()
  await page.waitForTimeout(150)
  check('clicking the button again closes the panel', (await page.getByTestId('bottom-panel').count()) === 0)
  await page.keyboard.press('Control+Alt+j')
  await page.waitForTimeout(100)
  check('a plugin command runs from its keyboard shortcut', (await page.evaluate(() => window.__shortcutRan)) === 1)
  await page.evaluate(() => window.__tinkerPlugins.setPluginEnabled('delta', false))
  await page.keyboard.press('Control+Alt+j')
  await page.waitForTimeout(100)
  check('…and stops when the plugin is disabled', (await page.evaluate(() => window.__shortcutRan)) === 1)

  // ── below 1024px: no ribbon (mobile layout) ─────────────────────────────
  await page.setViewportSize({ width: 800, height: 900 })
  await page.waitForTimeout(500)
  check('no ribbon below 1024px', (await page.getByTestId('activity-ribbon').count()) === 0)
  await shot('04-narrow')
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.waitForTimeout(500)
  check('ribbon returns when the window is wide again', await page.getByTestId('activity-ribbon').isVisible())

  check('no page errors or React update-while-rendering warnings', problems.length === 0, problems.join(' | '))
} catch (e) {
  console.log('ERROR', e.message)
  failed++
  await shot('error')
} finally {
  await browser.close()
}
console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
