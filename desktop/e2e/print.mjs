// Export to PDF in the desktop app, Local mode (no server): the page builds the A4 print document and
// the main process renders it to PDF itself (main/pdf.ts) and saves it where the Save dialog says
// (TINKER_E2E_SAVE_PDF stands in for the dialog). Both ways in: the note's ⋯ menu and File → Export
// to PDF…. Print… opens the system print dialog, which a test can't answer, so it isn't run here.
// Run: bun run desktop:build && node desktop/e2e/print.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'
import { check, desktopDir, finish } from './launch.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-print-e2e-'))
const ws = path.join(tmp, 'notes')
fs.mkdirSync(ws, { recursive: true })
fs.writeFileSync(
  path.join(ws, 'report.md'),
  '---\ntitle: Local report\n---\n\nSome **text**.\n\n```js\nconst x = 1\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```mermaid\ngraph TD; A-->B\n```\n',
)
const out1 = path.join(tmp, 'from-note-menu.pdf')
const out2 = path.join(tmp, 'from-file-menu.pdf')
const userData = path.join(tmp, 'profile')
const baseEnv = { ...process.env, TINKER_E2E: '1', TINKER_USER_DATA: userData, TINKER_E2E_OPEN_FILE: path.join(userData, 'opened-urls.txt') }

async function start(savePath) {
  const app = await electron.launch({ args: [desktopDir, path.join(ws, 'report.md')], cwd: desktopDir, env: { ...baseEnv, TINKER_E2E_SAVE_PDF: savePath } })
  const page = await app.firstWindow()
  const apiCalls = []
  page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/')) apiCalls.push(r.url()) })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.locator('.ProseMirror').first().waitFor({ timeout: 30000 })
  return { app, page, apiCalls, errors }
}

const isPdf = (file) => fs.existsSync(file) && fs.readFileSync(file).subarray(0, 5).toString() === '%PDF-'
const waitFor = async (file) => { for (let i = 0; i < 60 && !isPdf(file); i++) await new Promise((r) => setTimeout(r, 500)) }

let s = await start(out1)
try {
  await s.page.locator('button[title="Note actions"]').click()
  check('the note menu offers Print… and Export to PDF', (await s.page.getByTestId('note-print').count()) === 1 && (await s.page.getByTestId('note-export-pdf').count()) === 1)
  await s.page.getByTestId('note-export-pdf').click()
  await waitFor(out1)
  check('Export to PDF (note menu) saves a PDF made on this machine', isPdf(out1), fs.existsSync(out1) ? 'not a PDF' : 'no file')
  check('…a real document, not an empty page', isPdf(out1) && fs.statSync(out1).size > 10_000, String(fs.existsSync(out1) && fs.statSync(out1).size))
  check('…with a "PDF saved" notice', (await s.page.locator('text=PDF saved').count()) > 0)
  check('Local mode made no /api request for it', s.apiCalls.length === 0, s.apiCalls.join(', '))
  check('no page errors', s.errors.length === 0, s.errors.join(' | '))
} finally {
  await s.app.close().catch(() => {})
}

s = await start(out2)
try {
  const items = await s.app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.map((i) => i.label))
  check('the File menu has Print… and Export to PDF…', items.includes('Print…') && items.includes('Export to PDF…'), JSON.stringify(items))
  await s.app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.find((i) => i.label === 'Export to PDF…').click())
  await waitFor(out2)
  check('File → Export to PDF… saves the open note as a PDF', isPdf(out2))
} finally {
  await s.app.close().catch(() => {})
  fs.rmSync(tmp, { recursive: true, force: true })
}

finish()
