/**
 * Builds the copy of an HTML note that is shown in the sandboxed frame. The
 * stored file is never altered: everything here applies to the *render copy*
 * only.
 *
 * Defence in depth, because the document is untrusted:
 *  1. the frame is sandboxed (no scripts, no same-origin in view mode),
 *  2. a CSP meta tag at the top of the document allows only inline styles and
 *     `data:`/`blob:` images and fonts, so nothing can load or call out,
 *  3. this function removes what could navigate, submit or run: scripts,
 *     inline `on*` handlers, `javascript:` URLs, `<base>`, `<meta http-equiv>`,
 *     `<form action>`, frames/objects/embeds, `<link>`s and `@import`s.
 */
import { parse, serialize } from 'parse5'

export const RENDER_CSP =
  "default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; font-src data:; " +
  "form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; script-src 'none'"

export interface RenderOptions {
  /** `view`: fully neutralised copy. `edit`: body kept as written so edits map back to the source. */
  mode: 'view' | 'edit'
  /**
   * Maps a URL found in the document to one the frame may load (a `blob:` URL for a
   * vault attachment), or null to drop it. Called for `src`, `srcset`, `poster` and `data`.
   */
  resolveUrl?: (url: string) => string | null
  /** Ignore the document's colours' dark-mode handling and paint a white page (for pages that assume white). */
  forceLight?: boolean
}

interface P5Attr {
  name: string
  value: string
}
interface P5Node {
  nodeName: string
  tagName?: string
  attrs?: P5Attr[]
  childNodes?: P5Node[]
  content?: { childNodes: P5Node[] }
  parentNode?: P5Node | null
  value?: string
  data?: string
}

const DROP_IN_VIEW = new Set(['script', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'link', 'noscript'])
const URL_ATTRS = ['src', 'poster', 'data', 'background']
const SAFE_LINK = /^(https?:|mailto:|tel:|#)/i

function attr(n: P5Node, name: string): P5Attr | undefined {
  return n.attrs?.find((a) => a.name === name)
}
function removeAttr(n: P5Node, name: string): void {
  if (n.attrs) n.attrs = n.attrs.filter((a) => a.name !== name)
}
function setAttr(n: P5Node, name: string, value: string): void {
  const a = attr(n, name)
  if (a) a.value = value
  else (n.attrs ??= []).push({ name, value })
}
function isJavascriptUrl(v: string): boolean {
  return /^\s*javascript:/i.test(v.replace(/[\u0000- ]/g, ''))
}
function children(n: P5Node): P5Node[] {
  return n.nodeName === 'template' && n.content ? n.content.childNodes : (n.childNodes ?? [])
}

/** Removes `@import` and external `url()` from CSS; data: and blob: URLs stay. */
export function neutraliseCss(css: string): string {
  return css
    .replace(/@import\s+[^;]*;?/gi, '')
    .replace(/url\(\s*(['"]?)(?!data:|blob:|#)[^)]*\1\s*\)/gi, 'url()')
    .replace(/expression\s*\(/gi, '(')
}

function srcsetResolve(value: string, resolve: (u: string) => string | null): string {
  return value
    .split(',')
    .map((part) => {
      const [url, ...rest] = part.trim().split(/\s+/)
      const r = url ? resolve(url) : null
      return r ? [r, ...rest].join(' ') : ''
    })
    .filter(Boolean)
    .join(', ')
}

export function buildRenderCopy(source: string, opts: RenderOptions): string {
  const doc = parse(source) as unknown as P5Node
  const resolve = (url: string): string | null => {
    const u = url.trim()
    if (/^(data|blob):/i.test(u)) return u
    if (isJavascriptUrl(u)) return null
    return opts.resolveUrl ? opts.resolveUrl(u) : null
  }

  const visit = (parent: P5Node): void => {
    const kids = children(parent)
    for (let i = kids.length - 1; i >= 0; i--) {
      const n = kids[i]
      const tag = n.tagName?.toLowerCase()
      if (!tag) continue

      // Head-level hazards go in both modes (the head is never edited). In edit mode the body
      // must keep its exact shape so edits map back to the source, so a stray one there is
      // left in place; the CSP (`base-uri 'none'`, no style/script sources) already disarms it.
      const inHead = parent.tagName?.toLowerCase() === 'head'
      if ((tag === 'base' || (tag === 'meta' && attr(n, 'http-equiv')) || tag === 'link') && (inHead || opts.mode === 'view')) {
        kids.splice(i, 1)
        continue
      }
      if (opts.mode === 'view' && DROP_IN_VIEW.has(tag)) {
        kids.splice(i, 1)
        continue
      }
      if (tag === 'style') {
        for (const c of children(n)) if (c.nodeName === '#text' && c.value !== undefined) c.value = neutraliseCss(c.value)
      }

      if (opts.mode === 'view') {
        for (const a of [...(n.attrs ?? [])]) {
          const an = a.name.toLowerCase()
          if (an.startsWith('on')) removeAttr(n, a.name)
          else if (an === 'action' || an === 'formaction') removeAttr(n, a.name)
          else if (an === 'style') a.value = neutraliseCss(a.value)
          else if (an === 'srcset') a.value = srcsetResolve(a.value, resolve)
          else if (URL_ATTRS.includes(an)) {
            const r = resolve(a.value)
            if (r === null) removeAttr(n, a.name)
            else a.value = r
          }
        }
        if (tag === 'a' || tag === 'area') {
          const href = attr(n, 'href')
          if (href) {
            if (SAFE_LINK.test(href.value.trim()) && !isJavascriptUrl(href.value)) {
              if (!href.value.trim().startsWith('#')) {
                setAttr(n, 'target', '_blank')
                setAttr(n, 'rel', 'noopener noreferrer')
              }
            } else removeAttr(n, 'href')
          }
        }
      } else {
        // Edit mode keeps the body as written; only media is pointed at loadable URLs,
        // remembering the real value so the editor writes it back unchanged.
        for (const a of n.attrs ?? []) {
          const an = a.name.toLowerCase()
          if (an === 'src' || an === 'poster') {
            const r = resolve(a.value)
            if (r !== a.value) {
              n.attrs!.push({ name: `data-tn-orig-${a.name}`, value: a.value })
              a.value = r ?? ''
            }
          }
        }
      }
      visit(n)
    }
  }
  visit(doc)

  // Find <head> and prepend the CSP (and the colour scheme) so nothing before it can load.
  const html = children(doc).find((c) => c.tagName === 'html')
  const head = html && children(html).find((c) => c.tagName === 'head')
  if (head) {
    const mk = (name: string, attrs: P5Attr[]): P5Node => ({ nodeName: name, tagName: name, attrs, childNodes: [], parentNode: head })
    const extra: P5Node[] = [mk('meta', [{ name: 'http-equiv', value: 'Content-Security-Policy' }, { name: 'content', value: RENDER_CSP }])]
    if (opts.forceLight) {
      const style = mk('style', [])
      style.childNodes = [{ nodeName: '#text', value: ':root{color-scheme:light}html{background:#fff;color:#000}', parentNode: style }]
      extra.push(style)
    }
    head.childNodes = [...extra, ...(head.childNodes ?? [])]
  }
  return serialize(doc as never)
}
