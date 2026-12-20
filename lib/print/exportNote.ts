/**
 * Print and Export to PDF for the open note (the note's ⋯ menu, Ctrl+P, and the
 * desktop app's File menu). Both start from the same self-contained A4 document
 * (`printDocument.ts` + `printTemplate.ts`).
 *
 * Export to PDF picks where the PDF is made:
 * 1. **The server** (`POST /api/export/pdf`, headless Chromium) when the backend
 *    has one (`capabilities.pdfExport`) and the vault is not end-to-end
 *    encrypted: the document is plaintext, so an end-to-end vault never sends it.
 *    The web downloads the file; the desktop app asks where to save it.
 * 2. **This device**, for an end-to-end vault, desktop Local mode, or a server
 *    without Chromium: the desktop app renders it itself (`host.savePdf` with
 *    `html`); the web opens the print dialog, where "Save as PDF" is a destination.
 */
import { getHost } from '@/src/host'
import { buildPrintBody } from './printDocument'
import { pdfFileName, printHtml, type PrintBody } from './printTemplate'

/** Prints `html` through a hidden frame, so only the note is printed, never the app around it. */
export function printThroughFrame(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.setAttribute('aria-hidden', 'true')
    // Same origin (so this page can call print() on it), but no script may run inside it.
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals')
    frame.tabIndex = -1
    Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0', opacity: '0', pointerEvents: 'none' })
    // Printing focuses the frame; give focus back at once, or the next keys (Ctrl+S, typing) would go to it.
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    let done = false
    const finish = (err?: unknown) => {
      if (done) return
      done = true
      if (previous?.isConnected) previous.focus()
      else frame.blur()
      // Removing the frame while the dialog is still up would cancel the print in some browsers.
      setTimeout(() => frame.remove(), 1000)
      if (err) reject(err)
      else resolve()
    }
    frame.onload = () => {
      const win = frame.contentWindow
      if (!win) return finish(new Error('The print frame did not load'))
      win.addEventListener('afterprint', () => finish())
      try {
        win.focus()
        win.print() // blocks until the dialog closes in most browsers; afterprint covers the rest
        setTimeout(() => finish(), 0)
      } catch (err) {
        finish(err)
      }
    }
    frame.srcdoc = html
    document.body.appendChild(frame)
  })
}

export async function printNote(path: string, content: string): Promise<void> {
  await printThroughFrame(printHtml(await buildPrintBody(path, content)))
}

export type PdfOutcome =
  /** The server made it and the browser downloaded it. */
  | 'downloaded'
  /** Saved where the user chose (desktop app). */
  | 'saved'
  /** The user closed the save dialog. */
  | 'cancelled'
  /** No PDF could be made here: the print dialog was opened instead (choose "Save as PDF"). */
  | 'print-dialog'

export interface PdfOptions {
  /** The server may make it: the backend has `pdfExport` and the vault is not end-to-end encrypted. */
  useServer: boolean
  /** Called just before the print dialog opens as the fallback (to say "choose Save as PDF"). */
  onPrintDialog?: () => void
}

/** Server answers that mean "make it on this device instead", not an error. */
const LOCAL_FALLBACK = new Set(['pdf-unavailable', 'zero-knowledge'])

async function serverPdf(body: PrintBody): Promise<Uint8Array<ArrayBuffer> | null> {
  const res = await fetch('/api/export/pdf', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: body.title, html: body.bodyHtml, heading: body.heading }),
  })
  if (res.ok) return new Uint8Array(await res.arrayBuffer())
  const data = (await res.json().catch(() => null)) as { error?: string } | null
  if (data?.error && LOCAL_FALLBACK.has(data.error)) return null
  // An older server has no such route (404/405), and a note past the request-size cap is a 413:
  // make the PDF on this device instead.
  if (res.status === 404 || res.status === 405 || res.status === 413) return null
  throw new Error(data?.error ?? `The server could not make the PDF (HTTP ${res.status})`)
}

function download(bytes: Uint8Array<ArrayBuffer>, fileName: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export async function exportNotePdf(path: string, content: string, opts: PdfOptions): Promise<PdfOutcome> {
  const body = await buildPrintBody(path, content)
  const fileName = pdfFileName(body.title)
  const host = getHost()

  const bytes = opts.useServer ? await serverPdf(body) : null
  if (bytes) {
    if (host.savePdf) return (await host.savePdf({ fileName, bytes })) ? 'saved' : 'cancelled'
    download(bytes, fileName)
    return 'downloaded'
  }
  if (host.savePdf) return (await host.savePdf({ fileName, html: printHtml(body) })) ? 'saved' : 'cancelled'
  opts.onPrintDialog?.()
  await printThroughFrame(printHtml(body))
  return 'print-dialog'
}
