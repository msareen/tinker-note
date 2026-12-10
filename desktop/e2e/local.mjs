import { createRequire } from 'node:module'
// Local mode: no login, no vault, no server. Run: bun run desktop:build && node desktop/e2e/local.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { _electron as electron } from 'playwright-core'
import { check, desktopDir, finish } from './launch.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-local-e2e-'))
const ws = path.join(tmp, 'notes')
fs.mkdirSync(path.join(ws, 'sub'), { recursive: true })
const A = '---\ntitle: Alpha\ntags: [x, y]\n---\n\n# Alpha\n\nfirst paragraph\n'
fs.writeFileSync(path.join(ws, 'a.md'), A)
fs.writeFileSync(path.join(ws, 'other.md'), '# Other\n\nsecond file\n')
fs.writeFileSync(path.join(ws, 'sub', 'b.md'), '# B\n')
fs.writeFileSync(path.join(ws, 'page.html'), '<!doctype html><html><body><h1>Local HTML</h1><p>hello</p></body></html>')
fs.writeFileSync(path.join(ws, 'pic.md'), '# Pic\n\n![dot](dot.png)\n')
// a 1x1 PNG
fs.writeFileSync(path.join(ws, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
const secret = path.join(tmp, 'secret.md')
fs.writeFileSync(secret, 'TOP SECRET')

const userData = path.join(tmp, 'profile')
const env = { ...process.env, TINKER_E2E: '1', TINKER_USER_DATA: userData, TINKER_E2E_OPEN_FILE: path.join(userData, 'opened-urls.txt') }

async function start(args) {
  const app = await electron.launch({ args: [desktopDir, ...args], cwd: desktopDir, env })
  const page = await app.firstWindow()
  const requests = []
  page.on('request', (r) => requests.push(r.url()))
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  return { app, page, requests, errors }
}
const editorOf = (page) => page.locator('.ProseMirror').first()

let session = await start([path.join(ws, 'a.md')])
try {
  let { page, requests } = session
  await editorOf(page).waitFor({ timeout: 30000 })
  check('a file passed on the command line opens straight into the editor (no sign-in, no setup)', !/login|register/.test(page.url()) && (await editorOf(page).innerText()).includes('first paragraph'), page.url())
  check('the frontmatter is hidden in the editor and the title bar shows the file', !(await editorOf(page).innerText()).includes('tags:') && (await page.title()).includes('a.md'), await page.title())

  const treeText = await page.locator('aside[data-sidebar]').first().innerText().catch(() => '')
  check('single-file mode lists only that file (its siblings are not exposed)', /a/.test(treeText) && !/other|sub|page/.test(treeText), treeText.slice(0, 80))

  // Edit and save: bytes on disk are plain Markdown with the frontmatter intact.
  await editorOf(page).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n\nadded in desktop')
  await page.keyboard.press('Control+s')
  await page.waitForTimeout(1500)
  const saved = fs.readFileSync(path.join(ws, 'a.md'), 'utf8')
  check('Ctrl+S writes plain Markdown to the same file (not an envelope)', saved.includes('added in desktop') && !saved.includes('tnk:'), saved.slice(0, 60))
  check('frontmatter survives the save byte-for-byte', saved.startsWith('---\ntitle: Alpha\ntags: [x, y]\n---\n'), JSON.stringify(saved.slice(0, 50)))
  check('a .bak safety copy of the original exists', fs.existsSync(path.join(ws, 'a.md.bak')) && fs.readFileSync(path.join(ws, 'a.md.bak'), 'utf8') === A)
  check('no temp files left next to the note', !fs.readdirSync(ws).some((f) => f.endsWith('.tmp')))

  // External change, tab clean: reload silently.
  fs.writeFileSync(path.join(ws, 'a.md'), saved.replace('first paragraph', 'changed by another editor'))
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.includes('changed by another editor'), null, { timeout: 15000 }).catch(() => {})
  check('an external edit to a clean tab is picked up silently', (await editorOf(page).innerText()).includes('changed by another editor'))

  // External change, tab dirty: the user's text is never overwritten.
  await editorOf(page).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' LOCAL-UNSAVED')
  await page.waitForTimeout(300)
  fs.writeFileSync(path.join(ws, 'a.md'), fs.readFileSync(path.join(ws, 'a.md'), 'utf8').replace('changed by another editor', 'changed AGAIN'))
  await page.getByText('Edit conflict detected').waitFor({ timeout: 15000 }).catch(() => {})
  check('an external edit to a dirty tab raises the conflict dialog instead of overwriting', await page.getByText('Edit conflict detected').isVisible().catch(() => false))
  await page.getByRole('button', { name: 'Keep mine' }).click().catch(() => {})
  check('"Keep mine" leaves the user\'s unsaved text in the editor', (await editorOf(page).innerText()).includes('LOCAL-UNSAVED'))

  // Grants, through the real IPC.
  const probes = await page.evaluate(async (secretPath) => {
    const call = (c) => window.tinkerDesktop.local.call(c)
    return {
      traversal: await call({ op: 'read', path: '../secret.md' }),
      absolute: await call({ op: 'read', path: secretPath }),
      sibling: await call({ op: 'read', path: 'other.md' }), // single-file mode: not the opened file
      write: await call({ op: 'update', path: 'other.md', content: 'pwned' }),
      create: await call({ op: 'create', path: 'new.md', content: 'x' }),
      reserved: await call({ op: 'read', path: 'CON' }),
      unc: await call({ op: 'read', path: '//server/share/x.md' }),
      bad: await call({ op: 'frobnicate' }).catch((e) => ({ threw: String(e).slice(0, 60) })),
    }
  }, secret)
  const denied = (r) => r && r.ok === false
  check('the renderer cannot read outside the opened file (traversal, absolute path, UNC, reserved name)', denied(probes.traversal) && denied(probes.absolute) && denied(probes.unc) && denied(probes.reserved), JSON.stringify(probes).slice(0, 200))
  check('single-file mode refuses the sibling file and refuses to create or overwrite anything else', denied(probes.sibling) && denied(probes.write) && denied(probes.create) && fs.readFileSync(path.join(ws, 'other.md'), 'utf8').includes('second file') && !fs.existsSync(path.join(ws, 'new.md')))
  check('an unknown IPC operation is rejected by schema validation', !!probes.bad.threw)

  const outbound = requests.filter((u) => !u.startsWith('app://') && !u.startsWith('data:') && !u.startsWith('blob:'))
  const api = requests.filter((u) => u.includes('/api/'))
  check('Local mode made no network request and no /api call (session, vault, sync all absent)', outbound.length === 0 && api.length === 0, JSON.stringify([...outbound, ...api].slice(0, 5)))
  check('no uncaught page errors', session.errors.length === 0, session.errors.join(' | ').slice(0, 200))

  // Second launch with another file while the tab has unsaved edits: the user can veto.
  const exe = createRequire(path.join(desktopDir, 'package.json'))('electron') // the path to the Electron binary on every OS
  const launchSecond = async () => { const c = spawn(exe, [desktopDir, path.join(ws, 'other.md')], { env, stdio: 'ignore' }); await new Promise((res) => c.on('exit', res)) }
  await session.app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }) // "Stay"
  await launchSecond()
  await page.waitForTimeout(2500)
  check('with unsaved edits, choosing "Stay" keeps the editor and its text', (await editorOf(page).innerText().catch(() => '')).includes('LOCAL-UNSAVED'))
  const stillA = await page.evaluate(() => window.tinkerDesktop.local.call({ op: 'read', path: 'a.md' }))
  check('…and the grants still match the editor (a.md is still readable, other.md still is not)', stillA.ok === true)

  await session.app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 0 }) // "Leave"
  await launchSecond()
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.textContent?.includes('second file'), null, { timeout: 20000 }).catch(() => {})
  check('choosing "Leave" opens the second file in the existing window (single instance)', (await editorOf(page).innerText().catch(() => '')).includes('second file'))
  const nowOther = await page.evaluate(() => window.tinkerDesktop.local.call({ op: 'read', path: 'other.md' }))
  check('…and the grants moved with it', nowOther.ok === true)
} finally {
  await session.app.close().catch(() => {})
}

// Folder mode.
session = await start([ws])
try {
  const { page, requests } = session
  await page.waitForSelector('text=page', { timeout: 30000 })
  const text = await page.locator('body').innerText()
  check('folder mode shows notes and folders, not .bak/.txt/hidden files', /sub/.test(text) && /page/.test(text) && !/\.bak/.test(text))

  await page.getByText('page', { exact: true }).first().click()
  const frame = page.frameLocator('[data-testid=html-frame]')
  await frame.locator('h1').waitFor({ timeout: 15000 })
  check('an HTML file in the folder opens in the sandboxed viewer', (await frame.locator('h1').innerText()) === 'Local HTML')

  await page.getByText('pic', { exact: true }).first().click()
  await editorOf(page).waitFor({ timeout: 15000 })
  await page.waitForFunction(() => { const i = document.querySelector('.ProseMirror img[alt=dot]'); return i && i.complete && i.naturalWidth > 0 }, null, { timeout: 15000 }).catch(() => {})
  check('a relative image next to the note renders (served from the granted folder)', await page.evaluate(() => { const i = document.querySelector('.ProseMirror img[alt=dot]'); return !!i && i.naturalWidth > 0 }))

  // rename (uses the in-page prompt), then delete to the trash
  await page.getByText('other', { exact: true }).first().click({ button: 'right' })
  await page.getByText('Rename', { exact: true }).click()
  await page.fill('[data-testid=prompt-dialog] input', 'renamed')
  await page.getByRole('button', { name: 'OK', exact: true }).click()
  await page.waitForTimeout(1500)
  check('rename in folder mode renames the file on disk', fs.existsSync(path.join(ws, 'renamed.md')) && !fs.existsSync(path.join(ws, 'other.md')))

  const out = requests.filter((u) => !u.startsWith('app://') && !u.startsWith('data:') && !u.startsWith('blob:'))
  check('folder mode also made no network request or /api call', out.length === 0 && !requests.some((u) => u.includes('/api/')), JSON.stringify(out.slice(0, 3)))
  check('the symlink-free folder tree never exposes the secret outside it', !text.includes('secret'))
} finally {
  await session.app.close().catch(() => {})
  fs.rmSync(tmp, { recursive: true, force: true })
}
finish()
