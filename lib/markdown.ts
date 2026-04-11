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

const VIDEO_EXTS = /\.(mp4|webm|ogv|mov)$/i
const AUDIO_EXTS = /\.(mp3|ogg|wav|m4a|aac|flac)$/i

/**
 * Replace bare `<a href="...">` links whose href points to a media API path
 * for video/audio extensions with native HTML5 player tags.
 * Must run after remark converts markdown links → HTML anchor tags.
 */
function convertMediaLinksToHtml5(html: string): string {
  return html.replace(
    /<a\s+href="([^"]*\/api\/(media|blog\/media)\?path=([^"&]+))"[^>]*>([^<]*)<\/a>/g,
    (match, href, _endpoint, encodedFilename) => {
      const filename = decodeURIComponent(encodedFilename)
      if (VIDEO_EXTS.test(filename)) {
        return `<video controls src="${href}" preload="metadata" style="max-width:100%"></video>`
      }
      if (AUDIO_EXTS.test(filename)) {
        return `<audio controls src="${href}" preload="metadata" style="max-width:100%"></audio>`
      }
      return match // leave other links unchanged
    }
  )
}

/**
 * Resolve `media://filename.ext` references in markdown source to API URLs
 * before the remark pipeline runs.
 *
 * @param content  Raw markdown
 * @param mediaBase  API base path (default `/api/media`; pass `/api/blog/media` for public blog pages)
 */
function resolveMediaUrls(content: string, mediaBase: string): string {
  // Inline images: ![alt](media://filename)
  const withImages = content.replace(
    /!\[([^\]]*)\]\(media:\/\/([^)]+)\)/g,
    (_, alt, filename) => `![${alt}](${mediaBase}?path=${encodeURIComponent(filename)})`
  )
  // Links: [text](media://filename)  — audio/video will be converted to HTML5 tags later
  return withImages.replace(
    /\[([^\]]*)\]\(media:\/\/([^)]+)\)/g,
    (_, text, filename) => `[${text}](${mediaBase}?path=${encodeURIComponent(filename)})`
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

  // Step 2: Convert media links for video/audio → native HTML5 player tags
  const withHtml5Media = convertMediaLinksToHtml5(rawHtml)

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
    ADD_ATTR: ['class', 'controls', 'src', 'type', 'preload', 'style'],
  })

  // Step 6: Final pass - unescape HTML entities ONLY inside mermaid divs
  // so the mermaid client-side library gets the raw diagram code.
  return sanitizedHtml.replace(
    /<div class="mermaid">([\s\S]*?)<\/div>/g,
    (_, code: string) => `<div class="mermaid">${unescapeHtmlEntities(code)}</div>`
  )
}
