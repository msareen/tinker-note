// Startup behaviour: Local mode first, tinkernote.in as the configurable default server, and the command-line options.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'
import { desktopDir, check, finish, toSetup } from './launch.mjs'

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-start-'))
// What the Browse… button's folder picker "chooses" in a test run (the native dialog is skipped).
const pickedDir = path.join(os.tmpdir(), `tn-picked-${Date.now()}`)
fs.mkdirSync(pickedDir)
const start = (args = [], env = {}) => electron.launch({ args: [desktopDir, ...args], cwd: desktopDir, env: { ...process.env, TINKER_E2E: '1', TINKER_E2E_PICK_FOLDER: pickedDir, TINKER_USER_DATA: userData, TINKER_E2E_OPEN_FILE: path.join(userData, 'opened-urls.txt'), ...env } })
const settingsFile = path.join(userData, 'settings.json')
const readSettings = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
let app
try {
  // 1. Nothing configured, nothing passed.
  app = await start()
  let page = await app.firstWindow()
  await page.waitForSelector('.ProseMirror', { timeout: 30000 })
  const st = await page.evaluate(() => window.tinkerDesktop.local.getState())
  check('with nothing configured the app opens the default notes folder in Local mode', st.workspace?.kind === 'folder' && st.workspace.name === 'Tinker Notes', JSON.stringify(st))
  check('the folder was created with a Welcome note', fs.existsSync(path.join(userData, 'Tinker Notes', 'Welcome.md')))
  const s0 = await page.evaluate(() => window.tinkerDesktop.getSettings())
  check('the default server is https://tinkernote.in', s0.defaultServerUrl === 'https://tinkernote.in' && s0.serverUrl === '', JSON.stringify(s0))

  // 1b. The ribbon at the left edge says which mode this is.
  const ribbon = page.getByTestId('activity-ribbon')
  check('the activity ribbon is shown', await ribbon.isVisible())
  const pressed = async (id) => page.getByTestId(`activity-${id}`).getAttribute('aria-pressed')
  check('…with Local (disk) active and Online (cloud) not', (await pressed('local')) === 'true' && (await pressed('online')) === 'false')
  check('…and the Local item names the folder', (await page.getByTestId('activity-local').getAttribute('title')) === 'Local: Tinker Notes')

  // 1c. The first visit opens the Welcome note, and the sidebar is headed by the open folder.
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.startsWith('Welcome to Tinker Note'), null, { timeout: 15000 }).catch(() => {})
  check('the first run opens the Welcome note (not a blank page)', (await page.locator('.ProseMirror').first().innerText()).startsWith('Welcome to Tinker Note'))
  check('the sidebar is headed by the open folder', (await page.getByTestId('workspace-name').innerText()) === 'Tinker Notes')
  const projectDir = path.join(userData, 'Project Notes')
  fs.mkdirSync(projectDir)
  fs.writeFileSync(path.join(projectDir, 'plan.md'), '# Plan\n')
  await app.close()
  app = await start([projectDir])
  page = await app.firstWindow()
  await page.waitForFunction(() => document.querySelector('[data-testid=workspace-name]')?.textContent === 'Project Notes', null, { timeout: 30000 })
  await page.getByTestId('workspace-switcher').click()
  const menu = page.getByTestId('workspace-menu')
  const recentShown = await menu.getByTestId('workspace-recents').getByText('Tinker Notes', { exact: true }).waitFor({ timeout: 8000 }).then(() => true, () => false)
  check('the folder menu offers Open Folder… and lists the previous folder under Recent', (await menu.getByTestId('workspace-open-folder').isVisible()) && recentShown, await menu.innerText().catch(() => ''))
  await menu.getByTestId('workspace-recents').getByText('Tinker Notes', { exact: true }).click()
  const switched = await page.waitForFunction(() => document.querySelector('[data-testid=workspace-name]')?.textContent === 'Tinker Notes', null, { timeout: 20000 }).then(() => true, () => false)
  check('choosing a recent folder switches the workspace', switched)
  // The column (folder) view must not open scrolled past the start of its rows.
  await page.locator('aside[data-sidebar] button[title="Folder view"]').click()
  await page.waitForTimeout(1200)
  const strip = await page.evaluate(() => {
    const row = document.querySelector('aside[data-sidebar] [data-path="Welcome.md"]')
    const aside = document.querySelector('aside[data-sidebar]').getBoundingClientRect()
    return row ? Math.round(row.getBoundingClientRect().left - aside.left) : null
  })
  check('the folder view shows its rows from their start (not scrolled sideways)', strip !== null && strip >= 0, String(strip))
  await page.locator('aside[data-sidebar] button[title="Collapse folder view"]').click()

  // 2. The cloud item ("Connect to a Server…") shows the server screen with the default prefilled.
  await page.getByTestId('activity-online').click()
  await toSetup(page)
  check('the Connect screen is prefilled with tinkernote.in', (await page.inputValue('input[name=server-url]')) === 'https://tinkernote.in')

  // 3. The default is a setting: change it, and the Connect screen offers it.
  await page.evaluate(() => window.tinkerDesktop.setSettings({ defaultServerUrl: 'http://localhost:3000' }))
  check('changing the default server does not connect or log anything out', readSettings().serverUrl === '' && readSettings().defaultServerUrl === 'http://localhost:3000')
  await page.reload()
  await page.waitForSelector('[data-testid=desktop-setup]')
  check('…and the Connect screen now offers it', (await page.inputValue('input[name=server-url]')) === 'http://localhost:3000')
  const bad = await page.evaluate(() => window.tinkerDesktop.setSettings({ defaultServerUrl: 'http://evil.example.com' }).then(() => 'accepted', () => 'rejected'))
  check('an insecure remote default is refused', bad === 'rejected')

  // 4. The way back to local notes.
  await page.getByTestId('open-local-default').click()
  await page.waitForSelector('.ProseMirror', { timeout: 20000 })
  check('"Back to my local notes" returns to the notes folder', true)

  // 5. Settings → Desktop section exists in Local mode.
  await page.getByRole('button', { name: /settings/i }).first().click({ timeout: 8000 }).catch(() => {})
  const section = page.getByTestId('desktop-settings')
  check('Settings has a Desktop section with the default server and notes folder', await section.waitFor({ timeout: 8000 }).then(() => true, () => false))
  if (await section.count()) {
    await page.fill('input[name=default-server]', 'https://notes.home.test')
    await page.getByTestId('notes-dir-browse').click()
    await page.waitForFunction((d) => document.querySelector('input[name=notes-dir]')?.value === d, pickedDir, { timeout: 5000 }).catch(() => {})
    check('Browse… fills the notes folder from the folder picker', (await page.inputValue('input[name=notes-dir]')) === pickedDir, await page.inputValue('input[name=notes-dir]'))
    const other = path.join(os.tmpdir(), `tn-other-${Date.now()}`)
    fs.mkdirSync(other)
    await page.fill('input[name=notes-dir]', other)
    check('Settings shows the version and a Check for updates button', /Tinker Note \d+\.\d+\.\d+/.test(await page.getByTestId('updates').innerText()) && (await page.getByTestId('check-for-updates').isEnabled()))
    check('the terminal trust section is shown (asking is the default)', (await page.getByTestId('terminal-trust').innerText()).includes('You are asked before a terminal opens'))
    const granted = await page.evaluate(() => window.tinkerDesktop.setSettings({ terminalTrusted: true }).then(() => 'granted', () => 'refused'))
    check('page script cannot switch the terminal prompt off (only the native dialog can)', granted === 'refused' && readSettings().terminalTrusted !== true, granted)
    await page.getByTestId('desktop-settings-save').click()
    await page.waitForTimeout(800)
    check('saving from the UI persists both settings', readSettings().defaultServerUrl === 'https://notes.home.test' && readSettings().notesDir === other, JSON.stringify(readSettings()))
    await app.close()

    // 6. The saved notes folder is used on the next start (and a Welcome note is created there only when it is empty).
    app = await start()
    page = await app.firstWindow()
    await page.waitForSelector('.ProseMirror', { timeout: 30000 })
    const st2 = await page.evaluate(() => window.tinkerDesktop.local.getState())
    check('the saved notes folder is used on the next start', st2.workspace?.root && path.resolve(st2.workspace.root).toLowerCase() === path.resolve(other).toLowerCase(), JSON.stringify(st2.workspace))
    fs.rmSync(other, { recursive: true, force: true })
    fs.rmSync(pickedDir, { recursive: true, force: true })
  }
  await app.close()

  // 7. Flags: --notes-dir overrides for this run (and is not saved); --local beats a configured server.
  fs.writeFileSync(settingsFile, JSON.stringify({ serverUrl: 'http://localhost:3097', defaultServerUrl: 'https://tinkernote.in', notesDir: '' }))
  const flagDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tn-flag-')), 'FlagNotes')
  app = await start(['--local', '--notes-dir', flagDir])
  page = await app.firstWindow()
  await page.waitForSelector('.ProseMirror', { timeout: 30000 })
  const st3 = await page.evaluate(() => window.tinkerDesktop.local.getState())
  check('--local starts in Local mode even though a server is configured', st3.workspace?.kind === 'folder', JSON.stringify(st3.workspace))
  check('--notes-dir is the notes folder for this run (value not mistaken for a file to open)', st3.workspace?.name === 'FlagNotes' && fs.existsSync(path.join(flagDir, 'Welcome.md')), JSON.stringify(st3.workspace))
  check('…and is not saved', readSettings().notesDir === '')
  await app.close()

  // 8. --server connects (and is remembered).
  app = await start(['--server=http://localhost:3097'], {})
  page = await app.firstWindow()
  await page.waitForSelector('[data-testid=desktop-signin]', { timeout: 30000 })
  check('--server connects to that server (sign-in screen shown, not Local mode)', true)
  check('…and remembers it', readSettings().serverUrl === 'http://localhost:3097')
  const bogus = await (async () => { await app.close(); app = await start(['--server=ftp://nope']); const p = await app.firstWindow(); await p.waitForSelector('[data-testid=desktop-signin]', { timeout: 30000 }); return readSettings().serverUrl })()
  check('an invalid --server is ignored', bogus === 'http://localhost:3097')
  await app.close()

  // 9. Pointing the app at another server needs a native confirmation the page cannot give. A test run answers it
  // itself: TINKER_E2E_SERVER_CHANGE=deny is the user pressing Cancel.
  app = await start([], { TINKER_E2E_SERVER_CHANGE: 'deny' })
  page = await app.firstWindow()
  await page.waitForSelector('[data-testid=desktop-signin]', { timeout: 30000 })
  const refused = await page.evaluate(() => window.tinkerDesktop.setSettings({ serverUrl: 'https://evil.example.com' }).then(() => 'changed', () => 'refused'))
  check('script in the page cannot repoint the app at another server when the user says no', refused === 'refused' && readSettings().serverUrl === 'http://localhost:3097', `${refused} ${readSettings().serverUrl}`)
  const same = await page.evaluate(() => window.tinkerDesktop.setSettings({ defaultServerUrl: 'https://tinkernote.in' }).then(() => 'ok', () => 'refused'))
  check('settings that do not change the server need no confirmation', same === 'ok')
} finally {
  await app?.close().catch(() => {})
  fs.rmSync(userData, { recursive: true, force: true })
}
finish()
