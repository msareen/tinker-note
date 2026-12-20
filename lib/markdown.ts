import { createHash } from 'node:crypto'
import { MAX_PUBLIC_MARKDOWN_CHARS, renderMarkdown } from './markdownRender'

export { IMAGE_EXTS, VIDEO_EXTS, AUDIO_EXTS, TEXT_EXTS, MAX_PUBLIC_MARKDOWN_CHARS, renderMarkdown } from './markdownRender'

/*
 * The pipeline itself (media rewrite, GFM, Mermaid blocks, highlighting, and
 * the sanitizer, which is always last) is in `lib/markdownRender.ts`, which the
 * browser can import too. This module adds the render cache.
 */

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

  const html = await renderMarkdown(source, mediaBase)

  if (html.length <= CACHE_MAX_OUTPUT_CHARS) {
    renderCache.set(key, html)
    if (renderCache.size > CACHE_MAX_ENTRIES) renderCache.delete(renderCache.keys().next().value!)
  }
  return html
}
