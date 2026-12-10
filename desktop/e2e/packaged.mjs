// Launches the *packaged* app (release/win-unpacked, mac-universal or linux-unpacked; TINKER_PACKAGED_EXE overrides) and checks the release-only guarantees.
// Run after `bun run --cwd desktop dist:dir`.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'
import { check, desktopDir, finish } from './launch.mjs'

const defaults = {
  win32: ['win-unpacked', 'Tinker Note.exe'],
  darwin: ['mac-universal', 'Tinker Note.app', 'Contents', 'MacOS', 'Tinker Note'],
  linux: ['linux-unpacked', 'tinker-note'],
}
const exe = process.env.TINKER_PACKAGED_EXE ?? path.join(desktopDir, 'release', ...defaults[process.platform])
if (!fs.existsSync(exe)) { console.error(`not found: ${exe}`); process.exit(2) }

const hookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-hook-'))
const realDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-real-'))
const notesDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tn-notes-')), 'Tinker Notes') // never the real Documents folder
const app = await electron.launch({
  executablePath: exe,
  args: [`--user-data-dir=${realDir}`],
  env: { ...process.env, TINKER_E2E: '1', TINKER_USER_DATA: hookDir, TINKER_DEFAULT_NOTES_DIR: notesDir },
})
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ProseMirror', { timeout: 30000 })
  const info = await page.evaluate(() => window.tinkerDesktop.getAppInfo())
  check('the packaged app starts straight into Local mode (no server screen)', fs.existsSync(path.join(notesDir, 'Welcome.md')))
  check('it reports itself as packaged', info.packaged === true, JSON.stringify(info))
  check('the test hook (TINKER_E2E / TINKER_USER_DATA) is ignored in a packaged build', fs.readdirSync(hookDir).length === 0, JSON.stringify(fs.readdirSync(hookDir)))
  const update = await page.evaluate(() => window.tinkerDesktop.checkForUpdates())
  check('update check runs without crashing (no feed published yet)', ['up-to-date', 'available', 'error'].includes(update.status), JSON.stringify(update))
  // Windows/Linux: <dir>/resources/app.asar; macOS: <app>/Contents/Resources/app.asar (the exe sits in Contents/MacOS).
  const asar = process.platform === 'darwin' ? path.join(path.dirname(exe), '..', 'Resources', 'app.asar') : path.join(path.dirname(exe), 'resources', 'app.asar')
  check('app code ships in an asar archive', fs.existsSync(asar))
  const fuses = fs.readFileSync(exe)
  check('executable present with the expected product name', ['Tinker Note.exe', 'Tinker Note', 'tinker-note'].includes(path.basename(exe)) && fuses.length > 1e6)
} finally {
  await app.close().catch(() => {})
  fs.rmSync(hookDir, { recursive: true, force: true })
  fs.rmSync(realDir, { recursive: true, force: true })
}
finish()
