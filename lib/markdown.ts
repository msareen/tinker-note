import { createHash } from 'node:crypto'
import { remark } from 'remark'
import remarkGfm from 'remark-gfm'
import remarkHtml from 'remark-html'
import { rehype } from 'rehype'
import rehypeHighlight from 'rehype-highlight'
import DOMPurify from 'isomorphic-dompurify'

export const IMAGE_EXTS = /\.(jpg|jpeg|png|gif|webp|svg)$/i
export const VIDEO_EXTS = /\.(mp4|webm|ogv|mov)$/i
export const AUDIO_EXTS = /\.(mp3|ogg|wav|m4a|aac|flac)$/i
export const TEXT_EXTS = /\.(txt|md|log|csv)$/i

/**
 * Longest note (in characters) the public renderer will process; anything
 * longer is cut off. `POST /api/blog/publish` and `POST /api/share` refuse
 * larger content outright (`413`), so this only bites on older, already
 * published copies and on `POST /api/render`. Bounds the work one crafted post
 * can cost the server (S-06).
 */
export const MAX_PUBLIC_MARKDOWN_CHARS = 1_000_000

/*
 * Every scan below is linear in its input. The regexes that used to do the
 * media rewrite (`(!|)\[([^\]]*)\]\(media:\/\/([^)]+)\)` and the nested
 * `[^>]*alt="…"[^>]*>` ones) backtracked quadratically on runs of `[` or
 * repeated attributes, so one note could block the event loop for seconds.
 * Here a tag is cut with `[^<>]*` (which cannot run past the next `<`), its
 * attributes are read from that short string, and the markdown references are
 * found by searching for `](media://` and looking a bounded distance each way.
 */

/** Longest alt text / link label, and longest file name, a `media://` reference may have. */
const MAX_LABEL_CHARS = 2000
const MAX_FILENAME_CHARS = 512

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag)
  return m ? m[1] : null
}

/** Undo the entity escaping remark applies to attribute values, enough to read a URL. */
function decodeAttrEntities(s: string): string {
  return s.replace(/&(?:amp|#x26|#38);/gi, '&')
}

/** `/api/media?path=x` or `/api/blog/media?blogSlug=s&path=x` → `x`, else `null`. */
function mediaFilenameFromUrl(escapedHref: string): string | null {
  const href = decodeAttrEntities(escapedHref)
  if (href.length > 2048 || !/\/api\/(?:media|blog\/media)\?/.test(href)) return null
  try {
    const url = new URL(href, 'http://localhost')
    if (url.pathname !== '/api/media' && url.pathname !== '/api/blog/media') return null
    const p = url.searchParams.get('path')
    return p ? p : null
  } catch {
    return null
  }
}

/**
 * Replace media references (links or images) pointing to a media API path
 * for video/audio extensions with native HTML5 player tags.
 * Handles both markdown links [title](path) -> <a> and images ![alt](path) -> <img>.
 *
 * Inline `style` is not used (the sanitizer drops it, see S-11): sizing comes
 * from the `md-media`, `md-img-w` and `img-*` classes in `src/index.css`.
 */
function convertMediaRefsToHtml5(html: string): string {
  // <a href="…/api/media?path=…">label</a>
  let result = html.replace(/<a\s[^<>]*>[^<]*<\/a>/g, (match) => {
    const open = match.slice(0, match.indexOf('>') + 1)
    const href = attr(open, 'href')
    const filename = href === null ? null : mediaFilenameFromUrl(href)
    if (href === null || filename === null) return match
    const label = match.slice(open.length, -'</a>'.length)
    if (VIDEO_EXTS.test(filename)) {
      return `<video controls src="${href}" preload="metadata" class="md-media"></video>`
    }
    if (AUDIO_EXTS.test(filename)) {
      return `<audio controls src="${href}" preload="metadata" class="md-media"></audio>`
    }
    // "do not link if file type is 'text/plain'"
    if (TEXT_EXTS.test(filename)) return label || filename
    return match
  })

  // <img src="…/api/media?path=…" alt="…"> (for ![audio](media://…) used on non-images)
  result = result.replace(/<img\s[^<>]*>/g, (match) => {
    const src = attr(match, 'src')
    const filename = src === null ? null : mediaFilenameFromUrl(src)
    if (src === null || filename === null) return match
    const alt = attr(match, 'alt')
    if (alt === null) return match
    if (VIDEO_EXTS.test(filename)) {
      return `<video controls src="${src}" preload="metadata" class="md-media"></video>`
    }
    if (AUDIO_EXTS.test(filename)) {
      return `<audio controls src="${src}" preload="metadata" class="md-media"></audio>`
    }

    // Handle image sizes: ![alt|size](url) or ![alt|w:300](url)
    if (IMAGE_EXTS.test(filename)) {
      const parts = alt.split('|')
      const actualAlt = parts[0]
      const sizePart = parts[1]

      if (sizePart && sizePart.startsWith('w:')) {
        const px = parseInt(sizePart.slice(2), 10)
        const widthAttr = !isNaN(px) && px > 0 && px <= 10000 ? ` width="${px}"` : ''
        return `<img src="${src}" alt="${actualAlt}"${widthAttr} class="md-img-w" />`
      }

      const size = (sizePart || 'medium').toLowerCase()
      const sizeClass = ['small', 'medium', 'large'].includes(size) ? `img-${size}` : 'img-medium'
      return `<img src="${src}" alt="${actualAlt}" class="${sizeClass}" />`
    }

    // "do not link if file type is 'text/plain'"
    if (TEXT_EXTS.test(filename)) return alt.split('|')[0] || filename

    // For other extensions incorrectly used with ![]()
    return `<a href="${src}">${alt.split('|')[0] || filename}</a>`
  })

  return result
}

/**
 * Resolve `media://filename.ext` references in markdown source to API URLs
 * before the remark pipeline runs.
 *
 * Single pass: locate each `](media://`, then look back (to the nearest `[`,
 * giving up at a `]`) and forward (to the next `)`) a bounded distance.
 *
 * @param content  Raw markdown
 * @param mediaBase  API base path (default `/api/media`; pass `/api/blog/media` for public blog pages)
 */
function resolveMediaUrls(content: string, mediaBase: string): string {
  const MARK = '](media://'
  const sep = mediaBase.includes('?') ? '&' : '?'
  let out = ''
  let cursor = 0
  let from = 0

  for (;;) {
    const mark = content.indexOf(MARK, from)
    if (mark === -1) break
    from = mark + 1

    // Label: back to the nearest `[`; it cannot contain `]`.
    let open = -1
    const lowest = Math.max(cursor, mark - MAX_LABEL_CHARS)
    for (let i = mark - 1; i >= lowest; i--) {
      const c = content.charCodeAt(i)
      if (c === 93 /* ] */) break
      if (c === 91 /* [ */) {
        open = i
        break
      }
    }
    if (open === -1) continue

    // File name: up to the next `)`, at least one character.
    const nameStart = mark + MARK.length
    const nameLimit = Math.min(content.length, nameStart + MAX_FILENAME_CHARS)
    let close = -1
    for (let i = nameStart; i < nameLimit; i++) {
      if (content.charCodeAt(i) === 41 /* ) */) {
        close = i
        break
      }
    }
    if (close <= nameStart) continue

    const isImg = open - 1 >= cursor && content.charCodeAt(open - 1) === 33 /* ! */ ? '!' : ''
    const start = isImg ? open - 1 : open
    const label = content.slice(open + 1, mark)
    const filename = content.slice(nameStart, close)
    const url = `${mediaBase}${sep}path=${encodeURIComponent(filename)}`

    let replacement: string
    if (IMAGE_EXTS.test(filename)) {
      // Preserve the size if present in label: ![alt|size](media://...)
      replacement = `${isImg}[${label}](${url})`
    } else if (TEXT_EXTS.test(filename)) {
      // "do not link if file type is 'text/plain'": the label renders as plain text.
      replacement = label.split('|')[0] || filename
    } else if (isImg && !AUDIO_EXTS.test(filename) && !VIDEO_EXTS.test(filename)) {
      replacement = `[${label}](${url})`
    } else {
      replacement = `${isImg}[${label}](${url})`
    }

    out += content.slice(cursor, start) + replacement
    cursor = close + 1
    from = cursor
  }

  return cursor === 0 ? content : out + content.slice(cursor)
}

// ── Mermaid ──────────────────────────────────────────────────────────────────
//
// A ```mermaid fence becomes `<pre class="mermaid">source</pre>`, with the
// source as a plain text node (so it is entity-escaped on the way out). The
// browser reads `textContent` and hands it to Mermaid (`securityLevel:
// 'strict'`). Nothing un-escapes it afterwards: the sanitizer is the last step.

interface HastNode {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
  value?: string
}

function hasClass(node: HastNode, name: string): boolean {
  const cls = node.properties?.className
  return Array.isArray(cls) ? cls.includes(name) : typeof cls === 'string' && cls.split(/\s+/).includes(name)
}

function textOf(node: HastNode): string {
  let text = ''
  const stack: HastNode[] = [node]
  while (stack.length) {
    const n = stack.pop()!
    if (n.type === 'text' && typeof n.value === 'string') text += n.value
    if (n.children) for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i])
  }
  return text
}

/** rehype plugin: `pre > code.language-mermaid` → `pre.mermaid` holding the source text. */
function rehypeMermaidBlocks() {
  return (tree: HastNode) => {
    const stack: HastNode[] = [tree] // iterative: a deeply nested document must not overflow the call stack
    while (stack.length) {
      const node = stack.pop()!
      if (!node.children) continue
      if (node.type === 'element' && node.tagName === 'pre' && node.children.length === 1) {
        const code = node.children[0]
        if (code.type === 'element' && code.tagName === 'code' && hasClass(code, 'language-mermaid')) {
          node.properties = { className: ['mermaid'] }
          node.children = [{ type: 'text', value: textOf(code).trim() }]
          continue
        }
      }
      for (const child of node.children) stack.push(child)
    }
  }
}

// ── Output cache ─────────────────────────────────────────────────────────────
// A public post renders on every view; one crafted (or just large) post must
// not cost a full render each time. Keyed on the content hash, so an edit (or
// a different media base) is a new key and nothing can go stale.

const CACHE_MAX_ENTRIES = 200
const CACHE_MAX_OUTPUT_CHARS = 2_000_000
const renderCache = new Map<string, string>()

function cacheKey(content: string, mediaBase: string): string {
  return createHash('sha256').update(mediaBase).update('\0').update(content).digest('hex')
}

export async function markdownToHtml(
  content: string,
  mediaBase = '/api/media'
): Promise<string> {
  const source = content.length > MAX_PUBLIC_MARKDOWN_CHARS ? content.slice(0, MAX_PUBLIC_MARKDOWN_CHARS) : content

  const key = cacheKey(source, mediaBase)
  const hit = renderCache.get(key)
  if (hit !== undefined) {
    renderCache.delete(key) // refresh recency
    renderCache.set(key, hit)
    return hit
  }

  // Step 0: Resolve media:// refs to absolute API paths
  const resolved = resolveMediaUrls(source, mediaBase)

  // Step 1: remark converts markdown → HTML string (entities are escaped here)
  const remarkResult = await remark()
    .use(remarkGfm)
    .use(remarkHtml, { sanitize: false })
    .process(resolved)

  const rawHtml = remarkResult.toString()

  // Step 2: Convert media refs (links/images) for video/audio → native HTML5 player tags
  const withHtml5Media = convertMediaRefsToHtml5(rawHtml)

  // Step 3: mermaid fences → <pre class="mermaid">, then syntax highlighting for the rest
  const highlightedResult = await rehype()
    .use(rehypeMermaidBlocks)
    .use(rehypeHighlight, { detect: true })
    .process(withHtml5Media)

  // Step 4: sanitize — and nothing after it. `style` is refused: it would let a
  // public note position an overlay over the page (S-11).
  const html = DOMPurify.sanitize(highlightedResult.toString(), {
    ADD_TAGS: ['span', 'video', 'audio', 'source'],
    ADD_ATTR: ['class', 'controls', 'src', 'type', 'preload', 'alt'],
    FORBID_ATTR: ['style'],
  })

  if (html.length <= CACHE_MAX_OUTPUT_CHARS) {
    renderCache.set(key, html)
    if (renderCache.size > CACHE_MAX_ENTRIES) renderCache.delete(renderCache.keys().next().value!)
  }
  return html
}
