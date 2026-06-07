import { remark } from 'remark'
import remarkGfm from 'remark-gfm'
import remarkHtml from 'remark-html'
import { rehype } from 'rehype'
import rehypeHighlight from 'rehype-highlight'
import DOMPurify from 'isomorphic-dompurify'

function unescapeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

export const IMAGE_EXTS = /\.(jpg|jpeg|png|gif|webp|svg)$/i
export const VIDEO_EXTS = /\.(mp4|webm|ogv|mov)$/i
export const AUDIO_EXTS = /\.(mp3|ogg|wav|m4a|aac|flac)$/i
export const TEXT_EXTS = /\.(txt|md|log|csv)$/i

/**
 * Replace media references (links or images) pointing to a media API path
 * for video/audio extensions with native HTML5 player tags.
 * Handles both markdown links [title](path) -> <a> and images ![alt](path) -> <img>.
 */
function convertMediaRefsToHtml5(html: string): string {
  // Handle <a> tags
  let result = html.replace(
    /<a\s+href="([^"]*\/api\/(media|blog\/media)\?path=([^"&]+))"[^>]*>([^<]*)<\/a>/g,
    (match, href, _endpoint, encodedFilename, label) => {
      const filename = decodeURIComponent(encodedFilename)
      if (VIDEO_EXTS.test(filename)) {
        return `<video controls src="${href}" preload="metadata" style="max-width:100%"></video>`
      }
      if (AUDIO_EXTS.test(filename)) {
        return `<audio controls src="${href}" preload="metadata" style="max-width:100%"></audio>`
      }
      // "do not link if file type is 'text/plain'"
      if (TEXT_EXTS.test(filename)) {
        return label || filename
      }
      return match
    }
  )

  // Handle <img> tags (for cases where user used ![audio](media://...) syntax)
  result = result.replace(
    /<img\s+src="([^"]*\/api\/(media|blog\/media)\?path=([^"&]+))"[^>]*alt="([^"]*)"[^>]*>/g,
    (match, src, _endpoint, encodedFilename, alt) => {
      const filename = decodeURIComponent(encodedFilename)
      if (VIDEO_EXTS.test(filename)) {
        return `<video controls src="${src}" preload="metadata" style="max-width:100%"></video>`
      }
      if (AUDIO_EXTS.test(filename)) {
        return `<audio controls src="${src}" preload="metadata" style="max-width:100%"></audio>`
      }
      
      // Handle image sizes: ![alt|size](url) or ![alt|w:300](url)
      if (IMAGE_EXTS.test(filename)) {
        const parts = alt.split('|')
        const actualAlt = parts[0]
        const sizePart = parts[1]

        if (sizePart && sizePart.startsWith('w:')) {
          const px = parseInt(sizePart.slice(2), 10)
          const widthAttr = !isNaN(px) ? ` width="${px}"` : ''
          return `<img src="${src}" alt="${actualAlt}"${widthAttr} style="max-width:100%;height:auto;display:block;margin:1em 0" />`
        }

        const size = (sizePart || 'medium').toLowerCase()
        const sizeClass = ['small', 'medium', 'large'].includes(size) ? `img-${size}` : 'img-medium'
        return `<img src="${src}" alt="${actualAlt}" class="${sizeClass}" />`
      }

      // "do not link if file type is 'text/plain'"
      if (TEXT_EXTS.test(filename)) {
        return alt.split('|')[0] || filename
      }
      
      // For other extensions incorrectly used with ![]()
      return `<a href="${src}">${alt.split('|')[0] || filename}</a>`
    }
  )

  return result
}

/**
 * Resolve `media://filename.ext` references in markdown source to API URLs
 * before the remark pipeline runs.
 *
 * @param content  Raw markdown
 * @param mediaBase  API base path (default `/api/media`; pass `/api/blog/media` for public blog pages)
 */
function resolveMediaUrls(content: string, mediaBase: string): string {
  return content.replace(
    /(!|)\[([^\]]*)\]\(media:\/\/([^)]+)\)/g,
    (match, isImg, label, filename) => {
      const isActuallyImage = IMAGE_EXTS.test(filename)
      const encoded = encodeURIComponent(filename)
      const sep = mediaBase.includes('?') ? '&' : '?'
      const url = `${mediaBase}${sep}path=${encoded}`
      
      if (isActuallyImage) {
        // Preserve the size if present in label: ![alt|size](media://...)
        return `${isImg}[${label}](${url})`
      }
      
      if (TEXT_EXTS.test(filename)) {
        // "do not link if file type is 'text/plain'"
        // We return the label without the link syntax so it renders as plain text.
        return label.split('|')[0] || filename
      }

      if (isImg && !AUDIO_EXTS.test(filename) && !VIDEO_EXTS.test(filename)) {
        return `[${label}](${url})`
      }
      
      return `${isImg}[${label}](${url})`
    }
  )
}

export async function markdownToHtml(
  content: string,
  mediaBase = '/api/media'
): Promise<string> {
  // Step 0: Resolve media:// refs to absolute API paths
  const resolved = resolveMediaUrls(content, mediaBase)

  // Step 1: remark converts markdown → HTML string (entities are escaped here)
  const remarkResult = await remark()
    .use(remarkGfm)
    .use(remarkHtml, { sanitize: false })
    .process(resolved)

  const rawHtml = remarkResult.toString()

  // Step 2: Convert media refs (links/images) for video/audio → native HTML5 player tags
  const withHtml5Media = convertMediaRefsToHtml5(rawHtml)

  // Step 3: convert mermaid code blocks to div.mermaid
  // We keep entities escaped so DOMPurify doesn't mangle the content.
  const withMermaidDivs = withHtml5Media.replace(
    /<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g,
    (_, code: string) => `<div class="mermaid">${code.trim()}</div>`
  )

  // Step 4: rehype applies syntax highlighting to other code blocks
  const highlightedResult = await rehype()
    .use(rehypeHighlight, { detect: true })
    .process(withMermaidDivs)

  const highlightedHtml = highlightedResult.toString()

  // Step 5: sanitize, allowing tags needed by mermaid and HTML5 media
  const sanitizedHtml = DOMPurify.sanitize(highlightedHtml, {
    ADD_TAGS: ['span', 'video', 'audio', 'source'],
    ADD_ATTR: ['class', 'controls', 'src', 'type', 'preload', 'style', 'alt'],
  })

  // Step 6: Final pass - unescape HTML entities ONLY inside mermaid divs
  // so the mermaid client-side library gets the raw diagram code.
  return sanitizedHtml.replace(
    /<div class="mermaid">([\s\S]*?)<\/div>/g,
    (_, code: string) => `<div class="mermaid">${unescapeHtmlEntities(code)}</div>`
  )
}
