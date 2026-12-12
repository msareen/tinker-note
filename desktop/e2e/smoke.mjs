// Security checklist + basic launch, no server needed. Run: bun run desktop:build && node desktop/e2e/smoke.mjs
import fs from 'node:fs'
import { launch, check, finish, toSetup, openedUrlsFile } from './launch.mjs'

const { app, page, userData, close } = await launch()
try {
  await page.waitForSelector('.ProseMirror, [data-testid=desktop-setup]', { timeout: 30000 })
  check('loads from app://tinker and lands on /editor', page.url() === 'app://tinker/editor', page.url())
  check('first run with no server starts in Local mode, not on a server screen', !(await page.locator('[data-testid=desktop-setup]').count()))
  // Tailwind utilities must really be in the bundle (a wrong `content` path once produced an unstyled app that every other check missed).
  const css = await page.evaluate(() => {
    const probe = (cls) => { const d = document.createElement('div'); d.className = cls; document.body.appendChild(d); const cs = getComputedStyle(d); const r = { display: cs.display, maxWidth: cs.maxWidth, radius: cs.borderRadius }; d.remove(); return r }
    return { flex: probe('flex'), md: probe('max-w-md'), round: probe('rounded-md') }
  })
  check('the stylesheet includes the app\'s Tailwind utilities (flex, max-w-md, rounded-md)', css.flex.display === 'flex' && css.md.maxWidth === '448px' && css.round.radius !== '0px', JSON.stringify(css))
  const st = await page.evaluate(() => window.tinkerDesktop.local.getState())
  check('…in the default notes folder, with a Welcome note', st.workspace?.kind === 'folder' && st.workspace.name === 'Tinker Notes', JSON.stringify(st))
  check('the Welcome note is listed', await page.getByText('Welcome', { exact: true }).first().isVisible().catch(() => false))

  const env = await page.evaluate(() => ({
    require: typeof require, process: typeof process, module: typeof module, Buffer: typeof Buffer,
    secure: window.isSecureContext, subtle: !!(crypto && crypto.subtle), idb: !!window.indexedDB,
    api: Object.keys(window.tinkerDesktop || {}).sort(),
    sw: 'serviceWorker' in navigator ? 'present' : 'absent',
  }))
  check('no Node globals in the renderer (require/process/module)', env.require === 'undefined' && env.process === 'undefined' && env.module === 'undefined', JSON.stringify(env))
  check('app:// is a secure context with crypto.subtle and IndexedDB', env.secure && env.subtle && env.idb, JSON.stringify(env))
  check('preload exposes exactly the typed API', JSON.stringify(env.api) === JSON.stringify(['auth', 'checkForUpdates', 'getAppInfo', 'getSettings', 'local', 'onMenuCommand', 'openExternal', 'pickNotesFolder', 'runUpdateCheck', 'setSettings', 'terminal']), JSON.stringify(env.api))

  const info = await page.evaluate(() => window.tinkerDesktop.getAppInfo())
  check('IPC round trip works for the app page', typeof info.version === 'string' && info.packaged === false, JSON.stringify(info))

  const headers = await page.evaluate(async () => {
    const r = await fetch('/index.html')
    return { csp: r.headers.get('content-security-policy'), nosniff: r.headers.get('x-content-type-options'), status: r.status }
  })
  check('CSP header is present on app:// responses', !!headers.csp && headers.csp.includes("default-src 'self'") && !/https?:/.test(headers.csp), JSON.stringify(headers))

  const traversal = await page.evaluate(async () => {
    const out = {}
    for (const p of ['/%2e%2e/%2e%2e/package.json', '/..%2f..%2fpackage.json', '/assets/..%2f..%2f..%2fpackage.json', '/%2e%2e%5c%2e%2e%5cpackage.json']) {
      const r = await fetch(p)
      out[p] = r.status === 200 && (await r.text()).includes('"name"') ? 'LEAKED' : r.status
    }
    return out
  })
  check('path traversal on app:// never serves files outside the bundle', Object.values(traversal).every((v) => v !== 'LEAKED'), JSON.stringify(traversal))

  const before = app.windows().length
  const opened = await page.evaluate(() => window.open('https://external.invalid/opened', '_blank') === null)
  await page.waitForTimeout(500)
  check('window.open is denied (no new window, null handle)', opened && app.windows().length === before, `windows ${before}→${app.windows().length}`)

  await page.evaluate(() => { location.href = 'https://external.invalid/navigated' }).catch(() => {})
  await page.waitForTimeout(800)
  check('navigating the window to a foreign origin is blocked', page.url().startsWith('app://tinker/'), page.url())
  // Both were handed to the system browser, which under test means recorded, never really opened.
  const handed = fs.existsSync(openedUrlsFile(userData)) ? fs.readFileSync(openedUrlsFile(userData), 'utf8') : ''
  check('…and both https links go to the system browser (recorded under test, not opened)', handed.includes('https://external.invalid/opened') && handed.includes('https://external.invalid/navigated'), handed)
  await page.evaluate(() => { location.href = 'file:///C:/Windows/win.ini' }).catch(() => {})
  await page.waitForTimeout(500)
  check('navigating to file:// is blocked', page.url().startsWith('app://tinker/'), page.url())

  const geo = await page.evaluate(() => new Promise((res) => navigator.geolocation.getCurrentPosition(() => res('granted'), (e) => res(`denied:${e.code}`), { timeout: 3000 })))
  check('geolocation permission is denied', String(geo).startsWith('denied'), String(geo))

  const server = await page.evaluate(async () => (await fetch('/api/version')).status)
  check('/api with no server configured answers 503, not a crash', server === 503, String(server))

  const blog = await page.evaluate(async () => (await fetch('/blog/x')).status)
  check('server-rendered web pages (/blog) are not served by the desktop shell', blog === 404, String(blog))

  const bad = await page.evaluate(async () => { try { await window.tinkerDesktop.setSettings({ serverUrl: 'http://evil.example' }); return 'accepted' } catch { return 'rejected' } })
  check('IPC rejects an insecure server URL', bad === 'rejected', bad)
  const ext = await page.evaluate(async () => { try { await window.tinkerDesktop.openExternal('file:///C:/Windows/System32/calc.exe'); return 'accepted' } catch { return 'rejected' } })
  check('IPC rejects openExternal for non-https URLs', ext === 'rejected', ext)
} finally {
  await close()
}
finish()
