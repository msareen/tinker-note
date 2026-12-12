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
  // The integrated terminal's native module has to load from outside the asar (asarUnpack) and run a real shell.
  const unpacked = path.join(path.dirname(asar), 'app.asar.unpacked')
  check('the terminal\'s native module is unpacked next to the asar', fs.existsSync(unpacked) && JSON.stringify(fs.readdirSync(unpacked, { recursive: true })).includes('node-pty'))
  const shellOutput = await page.evaluate(() => new Promise((resolve) => {
    let out = ''
    const off = window.tinkerDesktop.terminal.onData(({ data }) => { out += data })
    window.tinkerDesktop.terminal.create({ cwd: '', cols: 80, rows: 24 }).then((r) => {
      if (!r.ok) return resolve(`error: ${r.error}`)
      setTimeout(() => window.tinkerDesktop.terminal.write(r.terminal.id, 'echo packaged-term-ok\r'), 1500)
      setTimeout(() => { off(); void window.tinkerDesktop.terminal.kill(r.terminal.id); resolve(out) }, 6000)
    })
  }))
  check('a terminal starts a shell in the packaged app', String(shellOutput).split('packaged-term-ok').length > 2, String(shellOutput).slice(-200))
  const helperDir = path.resolve(path.dirname(exe), '..', 'Resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'prebuilds')
  const modes = process.platform === 'darwin' && fs.existsSync(helperDir) ? fs.readdirSync(helperDir).map((d) => { try { return d + ': ' + (fs.statSync(path.join(helperDir, d, 'spawn-helper')).mode & 0o777).toString(8) } catch { return d + ': none' } }).join(', ') : ''
  if (modes) console.log('INFO  node-pty spawn-helper modes -> ' + modes)
  // On macOS the main executable is a small launcher (the code lives in the Electron Framework), so a lower floor there.
  const fuses = fs.readFileSync(exe)
  check('executable present with the expected product name', ['Tinker Note.exe', 'Tinker Note', 'tinker-note'].includes(path.basename(exe)) && fuses.length > (process.platform === 'darwin' ? 1e4 : 1e6), `${path.basename(exe)}, ${fuses.length} bytes`)
} finally {
  await app.close().catch(() => {})
  fs.rmSync(hookDir, { recursive: true, force: true })
  fs.rmSync(realDir, { recursive: true, force: true })
}
finish()
