/**
 * Builds a note's print body in the browser (`printTemplate.ts` wraps it into
 * the A4 document): the same markdown pipeline and sanitizer as the public pages
 * (`lib/markdownRender.ts`), from the text in the editor (unsaved edits
 * included), with everything made self-contained so the document can be printed
 * here, rendered to PDF by the desktop app, or sent to the server's Chromium,
 * which loads nothing from the network:
 *
 * - frontmatter is left out (as in the editor's view mode); a todo is printed as
 *   the readable page its share link shows (`shareableContent`);
 * - images become `data:` URIs, attachments of an encrypted vault decrypted on
 *   this device (`mediaBlobCache`); one that can't be read becomes a note in its place;
 * - audio and video become a line naming the file (paper can't play them);
 * - Mermaid diagrams are drawn to SVG here (labels as SVG text, no HTML inside).
 */
import { parseContent } from '@/lib/editorMarkdown'
import { shareableContent } from '@/lib/shareContent'
import { extractMediaFilename, resolveMediaSrc } from '@/lib/crypto/mediaBlobCache'
import { MAX_PRINT_TITLE, type PrintBody } from './printTemplate'

/** Total size of images a document carries; past it, further images are named rather than embedded. */
const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024

export async function buildPrintBody(path: string, raw: string): Promise<PrintBody> {
  const readable = shareableContent(path, raw)
  const { data, body } = parseContent(readable.content)
  const fmTitle = typeof data.title === 'string' ? data.title.trim() : ''
  const title = (fmTitle || readable.title).slice(0, MAX_PRINT_TITLE)

  const { renderMarkdown } = await import('@/lib/markdownRender')
  const html = await renderMarkdown(body, undefined, Infinity) // the whole note, not the public pages' 1 MB
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${html}</body></html>`, 'text/html')

  replaceAudioVideo(doc)
  await inlineImages(doc)
  await drawDiagrams(doc)

  const first = doc.body.firstElementChild
  const heading = !(first?.tagName === 'H1' && (first.textContent ?? '').trim() === title)
  // Mermaid's SVG and the inlined images went in after the pipeline's sanitize: sanitize the whole body again.
  const { sanitizePrintBody } = await import('@/lib/print/sanitizePrint')
  return { title, bodyHtml: sanitizePrintBody(doc.body.innerHTML), heading }
}

function placeholder(doc: Document, text: string): HTMLElement {
  const el = doc.createElement('span')
  el.className = 'print-media'
  el.textContent = text
  return el
}

function fileLabel(src: string | null): string {
  if (!src) return 'file'
  const name = extractMediaFilename(src) ?? src.split(/[?#]/)[0].split('/').pop() ?? src
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

function replaceAudioVideo(doc: Document): void {
  for (const el of Array.from(doc.querySelectorAll('audio, video'))) {
    const src = el.getAttribute('src') ?? el.querySelector('source')?.getAttribute('src') ?? null
    el.replaceWith(placeholder(doc, `${el.tagName === 'AUDIO' ? 'Audio' : 'Video'}: ${fileLabel(src)}`))
  }
}

/** The URL to fetch an image from: a decrypted `blob:` URL for an encrypted attachment, else the URL itself. */
function fetchableUrl(src: string): Promise<string> {
  return new Promise((resolve) => resolveMediaSrc(src, resolve))
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

async function inlineImages(doc: Document): Promise<void> {
  let total = 0
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = img.getAttribute('src')
    const alt = img.getAttribute('alt') ?? ''
    if (src?.startsWith('data:image/')) continue
    try {
      if (!src) throw new Error('no source')
      const res = await fetch(await fetchableUrl(src))
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = await res.blob()
      if (!blob.type.startsWith('image/') || blob.type === 'image/svg+xml') throw new Error('not a raster image')
      total += blob.size
      if (total > MAX_INLINE_IMAGE_BYTES) throw new Error('too large')
      img.setAttribute('src', await toDataUrl(blob))
      img.removeAttribute('srcset')
    } catch {
      img.replaceWith(placeholder(doc, `Image: ${alt.replace(/\|.*$/, '') || fileLabel(src)}`))
    }
  }
}

let diagramCount = 0

async function drawDiagrams(doc: Document): Promise<void> {
  const blocks = Array.from(doc.querySelectorAll('pre.mermaid'))
  if (blocks.length === 0) return
  let mermaid: typeof import('mermaid').default
  try {
    mermaid = (await import('mermaid')).default
  } catch {
    return // left as their source text
  }
  // Labels as SVG text: the server's sanitizer drops <foreignObject>, and it prints more reliably.
  mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false } })
  for (const pre of blocks) {
    try {
      const { svg } = await mermaid.render(`print-mermaid-${++diagramCount}`, pre.textContent ?? '')
      const box = doc.createElement('div')
      box.className = 'print-diagram'
      box.innerHTML = svg
      pre.replaceWith(box)
    } catch {
      /* an invalid diagram stays as its source */
    }
  }
}
