/**
 * HTML → PDF on the server, with headless Chromium (playwright-core), for
 * `POST /api/export/pdf`. The input is the self-contained A4 print document
 * (`lib/print/printTemplate.ts`), already sanitized by the route.
 *
 * The page is locked down so a document can't do anything but be laid out:
 * JavaScript is off, every request that isn't a `data:` URI is aborted (no
 * fetching from the server's network, no file:// reads), and each export gets
 * a fresh browser context that is closed afterwards.
 *
 * The browser is found in this order: `PDF_CHROMIUM_PATH` (a Chromium, Chrome
 * or Edge binary), Playwright's own Chromium (`bunx playwright-core install
 * chromium`), an installed Chrome or Edge, then the usual Linux paths (an
 * `apt install chromium` on a Raspberry Pi). With none, exports fail with
 * {@link PdfUnavailableError} and the app makes the PDF on the device instead.
 * One browser is shared, started on first use, closed after 5 idle minutes.
 */
import fs from 'node:fs'
import type { Browser, LaunchOptions } from 'playwright-core'
import { PDF_FOOTER_TEMPLATE } from './print/printTemplate'

export class PdfUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PdfUnavailableError'
  }
}

const IDLE_MS = 5 * 60_000
const RENDER_TIMEOUT_MS = 30_000
const MAX_CONCURRENT = 2

let browser: Promise<Browser> | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
let active = 0
const waiting: (() => void)[] = []

const LINUX_PATHS = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/snap/bin/chromium']

function candidates(): { label: string; opts: LaunchOptions }[] {
  const explicit = process.env.PDF_CHROMIUM_PATH?.trim()
  if (explicit) return [{ label: explicit, opts: { executablePath: explicit } }]
  return [
    { label: "Playwright's Chromium", opts: {} },
    { label: 'Chrome', opts: { channel: 'chrome' } },
    { label: 'Edge', opts: { channel: 'msedge' } },
    ...LINUX_PATHS.filter((p) => fs.existsSync(p)).map((p) => ({ label: p, opts: { executablePath: p } })),
  ]
}

async function launch(): Promise<Browser> {
  let chromium: typeof import('playwright-core').chromium
  try {
    chromium = (await import('playwright-core')).chromium
  } catch {
    throw new PdfUnavailableError('playwright-core is not installed')
  }
  const tried: string[] = []
  for (const c of candidates()) {
    try {
      return await chromium.launch({ headless: true, timeout: 20_000, ...c.opts })
    } catch {
      tried.push(c.label)
    }
  }
  throw new PdfUnavailableError(`No Chromium could be started (tried: ${tried.join(', ')}). Set PDF_CHROMIUM_PATH, or run \`bunx playwright-core install chromium\`.`)
}

function getBrowser(): Promise<Browser> {
  if (!browser) {
    const started = launch()
    browser = started
    // Forget only this browser: an idle close can finish after a newer one has started.
    const forget = () => {
      if (browser === started) browser = null
    }
    started.then((b) => b.on('disconnected', forget), forget) // a failed start is retried on the next export
  }
  return browser
}

function scheduleIdleClose(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (active > 0 || !browser) return
    const b = browser
    browser = null
    void b.then((x) => x.close()).catch(() => {})
  }, IDLE_MS)
  idleTimer.unref?.()
}

async function slot(): Promise<() => void> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r))
  active++
  return () => {
    active--
    waiting.shift()?.()
    scheduleIdleClose()
  }
}

/** Renders a complete HTML document to an A4 PDF, page numbers at the foot. */
export async function htmlToPdf(html: string): Promise<Uint8Array> {
  const release = await slot()
  try {
    const b = await getBrowser()
    const context = await b.newContext({ javaScriptEnabled: false, offline: true, acceptDownloads: false })
    try {
      await context.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()))
      const page = await context.newPage()
      page.setDefaultTimeout(RENDER_TIMEOUT_MS)
      await page.setContent(html, { waitUntil: 'load', timeout: RENDER_TIMEOUT_MS })
      await page.emulateMedia({ media: 'print' })
      const pdf = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: PDF_FOOTER_TEMPLATE,
      })
      return new Uint8Array(pdf)
    } finally {
      await context.close().catch(() => {})
    }
  } finally {
    release()
  }
}

/** For tests and shutdown: closes the shared browser now. */
export async function closePdfBrowser(): Promise<void> {
  const b = browser
  browser = null
  if (b) await b.then((x) => x.close()).catch(() => {})
}
