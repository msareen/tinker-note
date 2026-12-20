// Print and Export to PDF in a real browser (Playwright, headless Chrome) against a THROWAWAY server.
// Two password accounts: one end-to-end encrypted (its PDF must be made on the device: no request to
// /api/export/pdf, the print dialog opens) and one server-managed (the server's Chromium makes the
// PDF and the browser downloads it). For both, the print document is checked: A4, the title as a
// heading, frontmatter hidden, code highlighted, the table, the task list, the Mermaid diagram as
// SVG and the pasted (encrypted) image embedded as a data: URI, with no ciphertext anywhere.
//
//   env ORGANIZER_DIR=/tmp/print-vault NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=test-secret-0123456789abcdef \
//       SERVER_VAULT_KEY=$(bun run server-key generate | head -2 | tail -1) bun run dev --port 3097 &
//   E2E_SERVER=http://localhost:3097 E2E_ORGANIZER=/tmp/print-vault node e2ee-tests/web-print.mjs
//
// The server needs a Chromium for the server-managed half (lib/pdf.ts finds Chrome/Edge or
// PDF_CHROMIUM_PATH); without one it answers 503 and that half reports the fallback instead.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

const BASE = process.env.E2E_SERVER
const ORG = process.env.E2E_ORGANIZER
if (!BASE || !ORG) { console.error('set E2E_SERVER and E2E_ORGANIZER'); process.exit(2) }
const PASSWORD = 'correct horse battery staple'
const SHOTS = process.env.E2E_SHOTS

let failed = 0
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  [${extra}]` : ''}`)
  if (!ok) failed++
}

// 8×8 red PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC'

const NOTE = [
  '---',
  'title: Quarterly print test',
  'tags: [secret-frontmatter-tag]',
  '---',
  '',
  'Intro paragraph with **bold** text.',
  '',
  '```js',
  'const answer = 42',
  '```',
  '',
  '| Name | Score |',
  '| --- | --- |',
  '| Ada | 10 |',
  '',
  '- [x] done step',
  '- [ ] open step',
  '',
  '```mermaid',
  'graph TD; A-->B',
  '```',
  '',
].join('\n')

const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }), headless: true })

async function account(email, protection) {
  console.log(`\n── ${protection} account (${email}) ──`)
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true })
  const page = await context.newPage()
  const problems = []
  page.on('pageerror', (e) => problems.push(e.message))
  const exportRequests = []
  page.on('request', (r) => { if (r.url().includes('/api/export/pdf')) exportRequests.push(r.method()) })

  // ── account ──
  const usersFile = path.join(ORG, '.users.json')
  const known = () => fs.existsSync(usersFile) && JSON.parse(fs.readFileSync(usersFile, 'utf8')).some((u) => u.email === email)
  if (!known()) {
    await page.goto(`${BASE}/register`)
    await page.fill('input[name=username]', email)
    const t = page.locator('input[type=text]')
    await t.nth(0).fill('Print Tester')
    await t.nth(1).fill(email.split('@')[0].replace(/[^a-z0-9]/g, ''))
    await page.fill('input[name=new-password]', PASSWORD)
    await page.fill('input[name=new-password-confirm]', PASSWORD)
    if (protection === 'server-managed') await page.locator('input[name=protection]').nth(1).check()
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForTimeout(9000)
  }
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
  const me = users.find((u) => u.email === email)
  me.approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))
  const vaultDir = path.join(ORG, me.folderName)
  const vault = JSON.parse(fs.readFileSync(path.join(vaultDir, '.vault.json'), 'utf8'))
  check(`the vault is ${protection}`, protection === 'server-managed' ? vault.access === 'server-managed' : vault.access !== 'server-managed')

  await page.goto(`${BASE}/login`)
  await page.fill('input[type=email], input[name=username]', email)
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/editor/, { timeout: 60000 })
  await page.waitForSelector('aside[data-sidebar]', { timeout: 60000 })
  await page.waitForTimeout(1500)

  // ── a note: text in code mode, then a pasted image ──
  await page.getByRole('button', { name: 'New Note' }).first().click()
  await page.waitForTimeout(1500)
  await page.locator('button[title="Note actions"]').click()
  await page.getByRole('button', { name: 'code', exact: true }).click()
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText(NOTE)
  await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const file = new File([bytes], 'red.png', { type: 'image/png' })
    const dt = new DataTransfer()
    dt.items.add(file)
    const target = document.querySelector('.cm-content')
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, PNG)
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('media://'), null, { timeout: 15000 }).catch(() => {})
  const editorText = await page.locator('.cm-content').innerText()
  check('the pasted image went into the note', editorText.includes('media://'), editorText.slice(-200))
  await page.keyboard.press('Control+S')
  await page.waitForTimeout(1500)

  // Every print frame's document, captured as it is added.
  await page.evaluate(() => {
    window.__printDocs = []
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.tagName === 'IFRAME' && n.getAttribute('aria-hidden') === 'true') {
        window.__printSandbox = n.getAttribute('sandbox')
        const grab = () => n.srcdoc && window.__printDocs.push(n.srcdoc)
        grab() || setTimeout(grab, 0)
      }
    }).observe(document.body, { childList: true })
  })
  const printDocs = () => page.evaluate(() => window.__printDocs)

  // ── Print… from the note menu ──
  await page.locator('button[title="Note actions"]').click()
  await page.getByTestId('note-print').click()
  await page.waitForFunction(() => window.__printDocs.length > 0, null, { timeout: 30000 }).catch(() => {})
  const [doc] = await printDocs()
  check('Print… builds a print document in a hidden frame', !!doc)
  if (doc) {
    check('…on A4', doc.includes('@page { size: A4;'))
    check('…titled from the frontmatter, as a heading', doc.includes('<title>Quarterly print test</title>') && doc.includes('<h1 class="doc-title">Quarterly print test</h1>'))
    check('…without the frontmatter', !doc.includes('secret-frontmatter-tag'))
    check('…with the code highlighted', doc.includes('hljs'))
    check('…the table', doc.includes('<table') && doc.includes('Ada'))
    check('…the task list', doc.includes('type="checkbox"'))
    check('…the Mermaid diagram drawn as SVG', doc.includes('class="print-diagram"') && doc.includes('<svg'))
    check('…the image decrypted and embedded', /<img[^>]+src="data:image\/png;base64,/.test(doc))
    check('…and no ciphertext or API link anywhere', !doc.includes('tnk:') && !doc.includes('/api/media'))
    if (SHOTS) {
      const p = await context.newPage()
      await p.setContent(doc)
      await p.screenshot({ path: path.join(SHOTS, `print-${protection}.png`), fullPage: true })
      await p.close()
    }
  }

  // ── Ctrl+Shift+P ──
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+Shift+P')
  await page.waitForFunction(() => window.__printDocs.length > 1, null, { timeout: 30000 }).catch(() => {})
  check('Ctrl+Shift+P prints the note too', (await printDocs()).length === 2)
  check('…and Ctrl+P is still Search', await (async () => {
    await page.keyboard.press('Control+p')
    await page.waitForTimeout(500)
    const open = (await page.locator('input[placeholder*="earch"]').count()) > 0
    await page.keyboard.press('Escape')
    return open
  })())

  // ── Export to PDF ──
  const before = (await printDocs()).length
  if (protection === 'end-to-end') {
    await page.locator('button[title="Note actions"]').click()
    await page.getByTestId('note-export-pdf').click()
    await page.waitForFunction((n) => window.__printDocs.length > n, before, { timeout: 30000 }).catch(() => {})
    check('Export to PDF in an end-to-end vault never sends the note to the server', exportRequests.length === 0, JSON.stringify(exportRequests))
    check('…it opens the print dialog instead', (await printDocs()).length === before + 1)
    check('…saying to choose "Save as PDF"', (await page.locator('text=Save as PDF').count()) > 0)
  } else {
    const download = page.waitForEvent('download', { timeout: 60000 }).catch(() => null)
    await page.locator('button[title="Note actions"]').click()
    await page.getByTestId('note-export-pdf').click()
    const d = await download
    check('Export to PDF in a server-managed vault asks the server', exportRequests.includes('POST'))
    if (d) {
      const file = await d.path()
      const head = fs.readFileSync(file).subarray(0, 5).toString()
      check('…and downloads the PDF it made', d.suggestedFilename() === 'Quarterly print test.pdf' && head === '%PDF-', `${d.suggestedFilename()} ${head}`)
      check('…with a "PDF downloaded" notice', (await page.locator('text=PDF downloaded').count()) > 0)
      if (SHOTS) fs.copyFileSync(file, path.join(SHOTS, 'export-server-managed.pdf'))
    } else {
      const fellBack = (await printDocs()).length > before
      check('…the server has no Chromium, so it fell back to the print dialog', fellBack)
    }
  }

  // A server from before this feature answers its JSON 404: the PDF is made on the device instead.
  if (protection === 'server-managed') {
    await page.route('**/api/export/pdf', (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Not found"}' }))
    const n = (await printDocs()).length
    await page.locator('button[title="Note actions"]').click()
    await page.getByTestId('note-export-pdf').click()
    await page.waitForFunction((k) => window.__printDocs.length > k, n, { timeout: 30000 }).catch(() => {})
    check('an older server without the PDF route: it falls back to the print dialog', (await printDocs()).length === n + 1)
    check('…with no error notice', (await page.locator('text=Could not export').count()) === 0)
    await page.unroute('**/api/export/pdf')
  }

  // The print frame is sandboxed: same origin (so print() can be called on it), no script.
  const sandbox = await page.evaluate(() => window.__printSandbox)
  check('the print frame runs no script (sandboxed, same origin only)', (sandbox ?? '').split(' ').sort().join(' ') === 'allow-modals allow-same-origin', String(sandbox))

  check('no page errors', problems.length === 0, problems.join(' | '))
  await context.close()
}

try {
  await account('print-e2e@example.com', 'end-to-end')
  await account('print-sm@example.com', 'server-managed')
} catch (err) {
  console.error(err)
  failed++
} finally {
  await browser.close()
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
