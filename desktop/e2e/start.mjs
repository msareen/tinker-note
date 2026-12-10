// Startup behaviour: Local mode first, tinkernote.in as the configurable default server, and the command-line options.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'
import { desktopDir, check, finish, toSetup } from './launch.mjs'

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-start-'))
const start = (args = [], env = {}) => electron.launch({ args: [desktopDir, ...args], cwd: desktopDir, env: { ...process.env, TINKER_E2E: '1', TINKER_USER_DATA: userData, ...env } })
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

  // 2. "Connect to a Server…" shows the server screen with the default prefilled.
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
    const other = path.join(os.tmpdir(), `tn-other-${Date.now()}`)
    fs.mkdirSync(other)
    await page.fill('input[name=notes-dir]', other)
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
} finally {
  await app?.close().catch(() => {})
  fs.rmSync(userData, { recursive: true, force: true })
}
finish()
