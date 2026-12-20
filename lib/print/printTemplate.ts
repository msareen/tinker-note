/**
 * The A4 print document a note is printed and exported to PDF from. One
 * template for every route, so Print, the desktop's local PDF and the server's
 * PDF (`POST /api/export/pdf`, headless Chromium) look the same: the browser
 * builds the body (`lib/print/printDocument.ts`) and this wraps it.
 *
 * Browser- and server-safe (no DOM, no Node imports). The document is fully
 * self-contained: styles inline, images as `data:` URIs, diagrams as SVG, no
 * script; the server renders it with JavaScript off and the network blocked.
 */

/** Longest title the template prints (and the server accepts). */
export const MAX_PRINT_TITLE = 300

export const PRINT_CSS = `
@page { size: A4; margin: 18mm 16mm 20mm 16mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body {
  margin: 0;
  color: #1b1b1f;
  background: #fff;
  font: 10.5pt/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  overflow-wrap: break-word;
}
@media screen {
  body { background: #e9e9ee; }
  .print-doc { width: 210mm; min-height: 297mm; margin: 12px auto; padding: 18mm 16mm 20mm; background: #fff; box-shadow: 0 1px 6px rgba(0,0,0,.18); }
}
.doc-title { font-size: 22pt; line-height: 1.2; margin: 0 0 14pt; padding-bottom: 8pt; border-bottom: 1px solid #d9d9e0; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 16pt 0 6pt; break-after: avoid; page-break-after: avoid; }
h1 { font-size: 18pt; } h2 { font-size: 15pt; } h3 { font-size: 12.5pt; } h4 { font-size: 11pt; } h5, h6 { font-size: 10.5pt; }
.print-doc > :first-child { margin-top: 0; }
p, ul, ol, blockquote, pre, table, figure { margin: 0 0 8pt; }
ul, ol { padding-left: 18pt; }
li { margin: 2pt 0; }
li > input[type="checkbox"] { margin: 0 5pt 0 -14pt; vertical-align: middle; }
li:has(> input[type="checkbox"]) { list-style: none; }
a { color: #1d4ed8; text-decoration: underline; }
hr { border: 0; border-top: 1px solid #d9d9e0; margin: 12pt 0; }
blockquote { margin-left: 0; padding: 2pt 0 2pt 10pt; border-left: 3px solid #c7c7d1; color: #4a4a55; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; font-size: 9pt; }
:not(pre) > code { background: #f2f2f5; border-radius: 3px; padding: 0.5pt 3pt; }
pre { background: #f6f7f9; border: 1px solid #e3e3e8; border-radius: 4px; padding: 7pt 9pt; white-space: pre-wrap; word-break: break-word; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; font-size: 9.5pt; }
thead { display: table-header-group; }
tr, img, svg, figure, .print-media { break-inside: avoid; page-break-inside: avoid; }
th, td { border: 1px solid #d4d4dc; padding: 4pt 6pt; text-align: left; vertical-align: top; }
th { background: #f2f2f5; font-weight: 600; }
img { max-width: 100%; height: auto; }
pre.mermaid, .print-diagram { background: none; border: 0; padding: 0; text-align: center; }
.print-diagram svg { max-width: 100%; height: auto; }
.print-media { display: block; color: #5b5b66; font-style: italic; border: 1px dashed #c7c7d1; border-radius: 4px; padding: 5pt 8pt; margin: 0 0 8pt; }
.hljs-comment, .hljs-quote { color: #6a737d; font-style: italic; }
.hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-type, .hljs-meta .hljs-keyword { color: #cf222e; }
.hljs-string, .hljs-regexp, .hljs-addition, .hljs-attribute, .hljs-meta .hljs-string { color: #0a3069; }
.hljs-number, .hljs-built_in, .hljs-symbol, .hljs-bullet, .hljs-variable, .hljs-template-variable { color: #0550ae; }
.hljs-title, .hljs-section, .hljs-name, .hljs-selector-id, .hljs-selector-class { color: #8250df; }
.hljs-attr, .hljs-tag, .hljs-meta { color: #116329; }
.hljs-deletion { color: #82071e; background: #ffebe9; }
.hljs-addition { background: #dafbe1; }
.hljs-emphasis { font-style: italic; } .hljs-strong { font-weight: bold; }
`

/** HTML-escapes text for an element or attribute. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export interface PrintBody {
  title: string
  /** The note's rendered, sanitized and self-contained body (no title). */
  bodyHtml: string
  /** Print the title as a heading (false when the note already starts with it as its own `# heading`). */
  heading: boolean
}

/** The whole A4 document for a print body. */
export function printHtml({ title, bodyHtml, heading }: PrintBody): string {
  const t = escapeHtml(title.slice(0, MAX_PRINT_TITLE))
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${t}</title><style>${PRINT_CSS}</style></head>` +
    `<body><main class="print-doc">${heading && t ? `<h1 class="doc-title">${t}</h1>` : ''}${bodyHtml}</main></body></html>`
  )
}

/** A safe file name for the PDF of a note titled `title`. */
export function pdfFileName(title: string): string {
  const base = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120)
    .trim()
  return `${base || 'note'}.pdf`
}

/** Page numbers at the foot of every page of a PDF made by Chromium (server) or Electron (desktop). */
export const PDF_FOOTER_TEMPLATE =
  '<div style="width:100%;font-size:8px;color:#888;text-align:center;font-family:Arial,sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'
