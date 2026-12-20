import { BrowserWindow, session } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { WEB_PREFERENCES } from './security'

/**
 * Renders a note's A4 print document (`lib/print/printTemplate.ts`) to a PDF
 * here, for Export to PDF when the server doesn't (an end-to-end vault, Local
 * mode, a server without Chromium).
 *
 * The document comes from the page, so it gets a window of its own that can do
 * nothing but lay it out: hidden, JavaScript off, sandboxed, its own in-memory
 * session in which every request but the document file itself and `data:` URIs
 * is cancelled, no navigation, no popups. The document is written to a temp
 * file (a `data:` URL would hit Chromium's URL length limit with images inline)
 * and deleted afterwards.
 */
const PARTITION = 'tinker-pdf-render'
const allowed = new Set<string>()
let sessionReady = false

function renderSession(): Electron.Session {
  const ses = session.fromPartition(PARTITION) // no "persist:": in memory only
  if (!sessionReady) {
    sessionReady = true
    ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !(details.url.startsWith('data:') || allowed.has(details.url)) }))
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)
  }
  return ses
}

export async function renderPdf(html: string, footerTemplate: string): Promise<Buffer> {
  const file = path.join(os.tmpdir(), `tinker-print-${crypto.randomUUID()}.html`)
  const url = pathToFileURL(file).toString()
  await fs.writeFile(file, html, 'utf-8')
  allowed.add(url)
  const win = new BrowserWindow({
    show: false,
    webPreferences: { ...WEB_PREFERENCES, javascript: false, spellcheck: false, session: renderSession() },
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    await win.loadURL(url)
    return await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate,
    })
  } finally {
    allowed.delete(url)
    if (!win.isDestroyed()) win.destroy()
    await fs.rm(file, { force: true }).catch(() => {})
  }
}
