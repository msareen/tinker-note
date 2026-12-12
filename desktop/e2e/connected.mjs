// Connected mode against a throwaway server: register, sign in (unlocks the encrypted vault), create, save, rename.
// Needs: E2E_SERVER (e.g. http://localhost:3097) and E2E_ORGANIZER (the server's ORGANIZER_DIR).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch, check, finish, toSetup } from './launch.mjs'

const { E2E_SERVER, E2E_ORGANIZER } = process.env
if (!E2E_SERVER || !E2E_ORGANIZER) { console.error('set E2E_SERVER and E2E_ORGANIZER'); process.exit(2) }
const EMAIL = `desk-${Date.now()}@example.test`
const PASSWORD = 'correct horse battery staple'

const { page, userData, close } = await launch()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await toSetup(page)
  await page.fill('input[name=server-url]', E2E_SERVER)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.waitForSelector('[data-testid=desktop-signin]', { timeout: 20000 })
  check('after connecting, a signed-out window shows the browser sign-in screen', true)
  await page.getByTestId('signin-password').click()
  await page.waitForURL(/app:\/\/tinker\/login/, { timeout: 20000 })
  check('choosing password sign-in lands on /login through the proxy', true)

  // Register inside the desktop app.
  await page.goto('app://tinker/register')
  await page.fill('input[name=username]', EMAIL)
  const t = page.locator('input[type=text]')
  await t.nth(0).fill('Desk Tester')
  await t.nth(1).fill(`desk${Date.now() % 100000}`)
  await page.fill('input[name=new-password]', PASSWORD)
  await page.fill('input[name=new-password-confirm]', PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.waitForTimeout(9000)
  const usersFile = path.join(E2E_ORGANIZER, '.users.json')
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
  const me = users.find((u) => u.email === EMAIL)
  check('registration through app:// created the account (encrypted vault from birth)', !!me, JSON.stringify(users.map((u) => u.email)))
  me.approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))
  const vaultDir = path.join(E2E_ORGANIZER, me.folderName)
  check('the vault key record exists on the server', fs.existsSync(path.join(vaultDir, '.vault.json')))

  await page.goto('app://tinker/login')
  await page.fill('input[type=email], input[name=username]', EMAIL)
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/app:\/\/tinker\/editor/, { timeout: 40000 })
  await page.waitForSelector('text=New Note', { timeout: 40000 })
  check('email/password sign-in works through app:// and unlocks the vault in one step', true)

  check('the renderer never sees the session cookie', !/session-token/.test(await page.evaluate(() => document.cookie)))

  await page.getByText('New Note', { exact: true }).first().click()
  const editor = page.locator('.ProseMirror').first()
  await editor.waitFor({ timeout: 15000 })
  await editor.click()
  const marker = `desktop-e2e-${Date.now()}`
  await page.keyboard.type(`# Desktop note\n\n${marker}`)
  await page.keyboard.press('Control+s')
  await page.waitForTimeout(3000)
  const notes = fs.readdirSync(vaultDir).filter((f) => f.endsWith('.md'))
  check('Ctrl+S in the desktop app saved a note on the server', notes.length === 1, JSON.stringify(notes))
  const raw = notes.length ? fs.readFileSync(path.join(vaultDir, notes[0]), 'utf8') : ''
  check('the note is stored as an envelope, not plaintext', raw.includes('tnk:') && !raw.includes(marker), raw.slice(0, 60))

  // Rename uses the in-page prompt (Electron has no window.prompt).
  const row = page.getByText(/Desktop note|desktop/i).first()
  await row.click({ button: 'right' })
  await page.getByText('Rename', { exact: true }).click()
  await page.waitForSelector('[data-testid=prompt-dialog]', { timeout: 5000 })
  check('rename opens the desktop prompt dialog', true)
  await page.fill('[data-testid=prompt-dialog] input', 'renamed-from-desktop')
  await page.getByRole('button', { name: 'OK', exact: true }).click()
  await page.waitForTimeout(2500)
  check('the rename went through to the server', fs.existsSync(path.join(vaultDir, 'renamed-from-desktop.md')), JSON.stringify(fs.readdirSync(vaultDir)))

  // A reload locks the vault (the key lives in memory) but the session survives in the main process.
  await page.reload()
  await page.waitForSelector('input[type=password]', { timeout: 30000 })
  check('reload keeps the session (no redirect to /login) and asks for the Vault Password', page.url().startsWith('app://tinker/editor'), page.url())
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: /unlock/i }).first().click()
  await page.waitForSelector('text=renamed-from-desktop', { timeout: 30000 })
  check('unlocking decrypts and lists the renamed note', true)

  // The ribbon: cloud is the active mode here; the disk switches to local notes, the cloud back.
  const pressed = async (id) => page.getByTestId(`activity-${id}`).getAttribute('aria-pressed')
  check('the ribbon shows Online (cloud) active and Local (disk) not', (await pressed('online')) === 'true' && (await pressed('local')) === 'false')
  check('…and the cloud item names the server', (await page.getByTestId('activity-online').getAttribute('title')) === `Online: ${new URL(E2E_SERVER).host}`)
  // The Terminal plugin is offered while connected too: a shell starts in the home folder (the app's choice).
  const term = page.getByTestId('activity-toggle')
  check('the Terminal button is offered while connected to a server', (await term.count()) === 1)
  await term.click()
  await page.getByTestId('terminal-tab').first().waitFor({ timeout: 20000 })
  check('its button opens a terminal in the home folder', (await page.getByTestId('terminal-tab').first().innerText()).includes(path.basename(os.homedir())), await page.getByTestId('terminal-tab').first().innerText())
  await term.click()
  check('and hides the panel again', !(await page.getByTestId('bottom-panel').isVisible().catch(() => false)))
  await page.getByTestId('activity-local').click()
  await page.waitForFunction(() => window.tinkerDesktop.local.getState().then((s) => !!s.workspace), null, { timeout: 20000 })
  await page.waitForSelector('[data-testid=activity-local][aria-pressed=true]', { timeout: 20000 })
  check('clicking the disk switches to Local mode', true)
  await page.getByTestId('activity-online').click()
  // Back on the server the vault is locked again (the key lived in the old page).
  await page.waitForSelector('input[type=password]', { timeout: 30000 })
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: /unlock/i }).first().click()
  await page.waitForSelector('[data-testid=activity-online][aria-pressed=true]', { timeout: 30000 })
  const back = await page.evaluate(() => window.tinkerDesktop.local.getState())
  check('clicking the cloud goes back to the server', !back.workspace && page.url().startsWith('app://tinker/'), page.url())

  const settings = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'))
  check('only the server origin is persisted in settings (no credentials)', settings.serverUrl === E2E_SERVER && !/tnk_|token|cookie|session/i.test(JSON.stringify(settings)), JSON.stringify(settings))
  const logFile = path.join(userData, 'logs', 'main.log')
  const logs = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''
  check('logs exist and contain no password, token or cookie', logs.length > 0 && !logs.includes(PASSWORD) && !/session-token=[A-Za-z0-9]/.test(logs))
  check('no uncaught page errors', errors.length === 0, errors.join(' | ').slice(0, 200))
} finally {
  await close()
}
finish()
