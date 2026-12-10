/**
 * Whether a document may be edited inline. Inline editing lets the browser
 * make a document editable in a same-origin frame, so anything that could run
 * code or that the editor cannot round-trip faithfully is refused up front.
 * Source mode stays available for every document.
 */
import { parseSource, walk } from './parseSource'

/** Over this the page is not edited inline (the frame and the patch map get heavy). */
export const MAX_INLINE_EDIT_BYTES = 512 * 1024

export type RefusalCode =
  | 'too-large'
  | 'script'
  | 'event-handler'
  | 'embedded-content'
  | 'template'
  | 'shadow-dom'
  | 'contenteditable'
  | 'javascript-url'
  | 'no-body'

export interface Refusal {
  code: RefusalCode
  /** One line for the UI. */
  message: string
}

export type Eligibility = { eligible: true } | { eligible: false; reasons: Refusal[] }

const EMBEDDED = new Set(['iframe', 'frame', 'frameset', 'object', 'embed', 'applet'])

export function checkEditEligibility(source: string, opts: { maxBytes?: number } = {}): Eligibility {
  const reasons: Refusal[] = []
  const seen = new Set<RefusalCode>()
  const add = (code: RefusalCode, message: string) => {
    if (seen.has(code)) return
    seen.add(code)
    reasons.push({ code, message })
  }

  const max = opts.maxBytes ?? MAX_INLINE_EDIT_BYTES
  const bytes = new TextEncoder().encode(source).length
  if (bytes > max) add('too-large', `This page is ${(bytes / 1024).toFixed(0)} KB; inline editing is limited to ${(max / 1024).toFixed(0)} KB.`)

  const parsed = parseSource(source)
  if (!parsed.body || parsed.body.children.length === 0) add('no-body', 'This page has no body content to edit.')

  walk(parsed.root, (n) => {
    if (n.kind !== 'element') return
    if (n.name === 'script') add('script', 'This page contains <script>, so it can only be edited as source.')
    if (n.name === 'template') add('template', 'This page contains <template>, so it can only be edited as source.')
    if (EMBEDDED.has(n.name)) add('embedded-content', `This page embeds content with <${n.name}>, so it can only be edited as source.`)
    for (const a of n.attrs) {
      const an = a.name.toLowerCase()
      if (an.startsWith('on')) add('event-handler', 'This page has inline event handlers (onclick, onload, …), so it can only be edited as source.')
      if (an === 'contenteditable') add('contenteditable', 'This page already manages its own editing (contenteditable).')
      if (an === 'shadowrootmode' || an === 'shadowroot') add('shadow-dom', 'This page uses shadow DOM, so it can only be edited as source.')
      if ((an === 'href' || an === 'src' || an === 'action' || an === 'formaction' || an === 'data' || an === 'xlink:href') && /^\s*javascript:/i.test(a.value.replace(/[\u0000- ]/g, ''))) {
        add('javascript-url', 'This page has javascript: URLs, so it can only be edited as source.')
      }
    }
  })

  return reasons.length ? { eligible: false, reasons } : { eligible: true }
}
