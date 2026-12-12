// Local workspaces of several folders, "where is this file" actions, and the integrated terminal. No server needed.
// Run: bun run desktop:build && node desktop/e2e/workspace.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'
import { desktopDir, check, finish } from './launch.mjs'

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-ws-e2e-'))
const env = { ...process.env, TINKER_E2E: '1', TINKER_USER_DATA: userData, TINKER_E2E_OPEN_FILE: path.join(userData, 'opened-urls.txt') }
const errors = []
async function start() {
  const app = await electron.launch({ args: [desktopDir], cwd: desktopDir, env })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  await page.waitForSelector('[data-testid=workspace-name]', { timeout: 30000 })
  return { app, page }
}
const projectDir = path.join(userData, 'Project B')
fs.mkdirSync(projectDir)
fs.writeFileSync(path.join(projectDir, 'plan.md'), '# Plan B\n')
fs.mkdirSync(path.join(projectDir, 'sub'))
fs.writeFileSync(path.join(projectDir, 'sub', 'deep.md'), '# Deep\n')
// A file's element is its row. A folder's element also holds its (expanded) children, so click its own row.
const tree = (page, p) => page.locator(`aside[data-sidebar] [data-path="${p}"]`).first()
const folderRow = (page, p) => page.locator(`aside[data-sidebar] [data-path="${p}"] > div`).first()

let { app, page } = await start()
try {
  // 1. Add a second folder: the native picker is answered from the main process.
  await app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }) }, projectDir)
  await page.getByTestId('workspace-switcher').click()
  await page.getByTestId('workspace-add-folder').click()
  const added = await page.waitForFunction(() => document.querySelector('[data-testid=workspace-name]')?.textContent === 'Tinker Notes + 1 more', null, { timeout: 20000 }).then(() => true, () => false)
  check('Add Folder to Workspace makes a workspace of both folders', added)
  await folderRow(page, 'Project B').waitFor({ timeout: 10000 })
  const top = await page.locator('aside[data-sidebar] [data-tree-node][data-type=folder]').evaluateAll((n) => n.map((x) => x.dataset.path).filter((p) => !p.includes('/')))
  check('each folder is a top-level entry of the tree', JSON.stringify(top) === JSON.stringify(['Tinker Notes', 'Project B']), JSON.stringify(top))

  // 2. New Note with no folder chosen goes into the first folder.
  await page.locator('aside[data-sidebar]').getByText('New Note', { exact: true }).first().click()
  await page.waitForTimeout(1200)
  check('a new note goes into the first folder', fs.existsSync(path.join(userData, 'Tinker Notes', 'new-note.md')), JSON.stringify(fs.readdirSync(path.join(userData, 'Tinker Notes'))))

  // 3. A note from the second folder opens and saves there.
  if (!(await tree(page, 'Project B/plan.md').isVisible())) await folderRow(page, 'Project B').click() // expand if collapsed
  await tree(page, 'Project B/plan.md').click()
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.startsWith('Plan B'), null, { timeout: 10000 })
  await page.locator('.ProseMirror').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' edited')
  await page.keyboard.press('Control+s')
  await page.waitForTimeout(800)
  check('a note in the second folder is saved in that folder', fs.readFileSync(path.join(projectDir, 'plan.md'), 'utf8').includes('edited'))

  // 3b. The folder (column) view: breadcrumbs show where you are, and take you back.
  await page.locator('aside[data-sidebar] button[title="Folder view"]').click()
  const crumbs = page.getByTestId('explorer-breadcrumbs')
  await crumbs.waitFor({ timeout: 10000 })
  const col = (p) => page.locator(`aside[data-sidebar] [data-path="${p}"]`).first()
  const back = page.getByTestId('explorer-back')
  const crumbText = () => page.locator('[data-testid^=crumb-]').evaluateAll((b) => b.map((x) => x.textContent.trim()).filter(Boolean))
  check('the folder view shows breadcrumbs, with Back disabled at the top', (await back.isDisabled()) && (await crumbText()).length === 0)
  await col('Project B').click()
  await page.getByTestId('crumb-1').waitFor({ timeout: 5000 })
  await col('Project B/sub').click()
  await page.getByTestId('crumb-2').waitFor({ timeout: 5000 })
  check('opening folders adds a crumb for each, across the workspace folders', JSON.stringify(await crumbText()) === JSON.stringify(['Project B', 'sub']), JSON.stringify(await crumbText()))
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'breadcrumbs.png') })
  check('the current folder is marked and Back is enabled', (await page.getByTestId('crumb-2').getAttribute('aria-current')) === 'location' && (await back.isEnabled()))
  await page.getByTestId('crumb-1').click()
  await page.getByTestId('crumb-2').waitFor({ state: 'detached', timeout: 5000 })
  check('clicking a crumb closes the columns to its right', JSON.stringify(await crumbText()) === JSON.stringify(['Project B']) && (await page.getByTestId('crumb-1').getAttribute('aria-current')) === 'location')
  await back.click()
  await page.getByTestId('crumb-1').waitFor({ state: 'detached', timeout: 5000 })
  check('Back closes the newest column and is disabled again at the top', (await back.isDisabled()) && !(await col('Project B/sub').isVisible().catch(() => false)))
  await col('Project B').click()
  await col('Project B/sub').click()
  await page.getByTestId('crumb-2').waitFor({ timeout: 5000 })
  await page.getByTestId('crumb-0').click()
  await page.getByTestId('crumb-1').waitFor({ state: 'detached', timeout: 5000 })
  check('the home crumb returns to the top level', (await back.isDisabled()) && (await crumbText()).length === 0)
  await page.locator('aside[data-sidebar] button[title="Collapse folder view"]').click()
  await folderRow(page, 'Project B').waitFor({ timeout: 10000 })

  // 4. Where a file lives: the right-click actions.
  await tree(page, 'Project B/plan.md').click({ button: 'right' })
  await page.getByTestId('file-action-reveal').waitFor({ timeout: 5000 })
  const actions = await page.locator('[data-testid^=file-action-]').evaluateAll((b) => b.map((x) => x.dataset.testid.replace('file-action-', '')))
  check('right-click offers reveal, copy path and both terminals', ['reveal', 'copy-path', 'terminal', 'system-terminal'].every((a) => actions.includes(a)), JSON.stringify(actions))
  await app.evaluate(({ clipboard }) => clipboard.writeText(''))
  await page.getByTestId('file-action-copy-path').click()
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText())
  check('Copy Path puts the file\'s real location on the clipboard', path.resolve(copied).toLowerCase() === path.resolve(projectDir, 'plan.md').toLowerCase(), copied)
  await app.evaluate(({ clipboard }) => clipboard.writeText(''))
  await folderRow(page, 'Project B').click({ button: 'right' })
  const removable = await page.getByTestId('file-action-remove-folder').waitFor({ timeout: 5000 }).then(() => true, () => false)
  check('a workspace folder can be removed from the workspace (right-click)', removable, (await page.locator('[data-testid^=file-action-]').evaluateAll((b) => b.map((x) => x.dataset.testid))).join(','))
  await page.keyboard.press('Escape')
  const outside = await page.evaluate(() => window.tinkerDesktop.local.copyPath('Project B/../../outside.md'))
  check('paths outside the workspace are refused', outside === false)

  // 5. The integrated terminal: Ctrl+` opens it in the workspace, a command runs, Ctrl+Shift+` adds a tab.
  await page.keyboard.press('Control+Backquote')
  await page.getByTestId('terminal-tab').first().waitFor({ timeout: 15000 })
  await page.waitForTimeout(2500)
  await page.keyboard.type('echo tn-term-ok')
  await page.keyboard.press('Enter')
  const ran = await page.waitForFunction(() => (document.querySelector('[data-testid=terminal-body]')?.textContent ?? '').split('tn-term-ok').length > 2, null, { timeout: 15000 }).then(() => true, () => false)
  check('Ctrl+` opens a terminal and runs a command in it', ran, (await page.getByTestId('terminal-body').innerText()).slice(-200))
  await page.keyboard.press('Control+Shift+Backquote')
  const two = await page.waitForFunction(() => document.querySelectorAll('[data-testid=terminal-tab]').length === 2, null, { timeout: 15000 }).then(() => true, () => false)
  check('Ctrl+Shift+` opens a second terminal as a tab', two)
  await page.getByTestId('terminal-tab').nth(1).getByRole('button').click()
  const one = await page.waitForFunction(() => document.querySelectorAll('[data-testid=terminal-tab]').length === 1, null, { timeout: 10000 }).then(() => true, () => false)
  check('a terminal tab can be killed', one)
  await page.keyboard.press('Control+Backquote')
  check('Ctrl+` hides the panel again', !(await page.getByTestId('terminal-panel').isVisible().catch(() => false)))
  const refused = await page.evaluate(() => window.tinkerDesktop.terminal.create({ cwd: '../..', cols: 80, rows: 24 }))
  check('a terminal cannot start outside the workspace', refused.ok === false, JSON.stringify(refused))

  // The terminal is a plugin: its ribbon button shows the shared bottom panel (and starts a shell if none is open).
  const rib = page.getByTestId('activity-toggle')
  check('the ribbon has a Terminal button, not pressed while the panel is hidden', (await rib.getAttribute('aria-pressed')) === 'false')
  await rib.click()
  await page.getByTestId('terminal-tab').first().waitFor({ timeout: 15000 })
  check('its button opens the panel, starts a shell and shows as pressed', (await rib.getAttribute('aria-pressed')) === 'true' && (await page.getByTestId('bottom-panel').isVisible()))
  const h0 = (await page.getByTestId('bottom-panel').boundingBox()).height
  const grip = await page.getByTestId('bottom-panel-resize').boundingBox()
  await page.mouse.move(grip.x + 40, grip.y + 3)
  await page.mouse.down()
  await page.mouse.move(grip.x + 40, grip.y - 70, { steps: 6 })
  await page.mouse.up()
  const h1 = (await page.getByTestId('bottom-panel').boundingBox()).height
  check('dragging the top edge resizes the panel and the height is remembered', h1 > h0 + 40 && Number(await page.evaluate(() => localStorage.getItem('bottom-panel-height'))) === Math.round(h1), `${h0} -> ${h1}`)
  await rib.click()
  check('clicking the button again hides the panel', !(await page.getByTestId('bottom-panel').isVisible().catch(() => false)) && (await rib.getAttribute('aria-pressed')) === 'false')
  // Killing the last shell closes the panel; the button then starts a fresh shell by itself.
  await rib.click()
  await page.getByTestId('terminal-tab').first().waitFor({ timeout: 15000 })
  await page.getByTestId('terminal-tab').first().getByRole('button').click()
  await page.getByTestId('bottom-panel').waitFor({ state: 'hidden', timeout: 10000 })
  check('killing the last shell closes the panel', true)
  await rib.click()
  const restarted = await page.getByTestId('terminal-tab').first().waitFor({ timeout: 15000 }).then(() => true, () => false)
  check('the button starts a new shell when none is running', restarted)

  // The marketplace lists the terminal; disabling it takes the button away, enabling brings it back.
  await page.getByTestId('activity-marketplace').click()
  await page.getByTestId('marketplace').waitFor({ timeout: 10000 })
  check('the marketplace lists the Terminal plugin as installed', (await page.getByTestId('plugin-card-terminal').getAttribute('data-state')) === 'enabled')
  await page.getByTestId('plugin-action-terminal-disable').click()
  await page.waitForSelector('[data-testid="plugin-card-terminal"][data-state="disabled"]', { timeout: 10000 })
  check('disabling Terminal removes its ribbon button', (await page.getByTestId('activity-toggle').count()) === 0)
  await page.getByTestId('plugin-action-terminal-enable').click()
  await page.waitForSelector('[data-testid="plugin-card-terminal"][data-state="enabled"]', { timeout: 10000 })
  check('enabling it brings the button back', (await page.getByTestId('activity-toggle').count()) === 1)
  await page.getByTestId('marketplace-close').click()
  await app.close()

  // 6. The workspace comes back on the next start; removing a folder leaves its files on disk.
  ;({ app, page } = await start())
  check('the workspace is reopened on the next start', (await page.getByTestId('workspace-name').innerText()) === 'Tinker Notes + 1 more')
  await page.getByTestId('workspace-switcher').click()
  await page.getByTestId('workspace-remove-folder').nth(1).click()
  const removed = await page.waitForFunction(() => document.querySelector('[data-testid=workspace-name]')?.textContent === 'Tinker Notes', null, { timeout: 20000 }).then(() => true, () => false)
  check('removing a folder from the workspace leaves one folder, its files on disk', removed && fs.existsSync(path.join(projectDir, 'plan.md')))
  check('no uncaught page errors', errors.length === 0, errors.join(' | ').slice(0, 300))
} finally {
  await app.close().catch(() => {})
  fs.rmSync(userData, { recursive: true, force: true })
}
finish()
