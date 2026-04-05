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

export async function markdownToHtml(content: string): Promise<string> {
  // Step 1: remark converts markdown → HTML string (entities are escaped here)
  const remarkResult = await remark()
    .use(remarkGfm)
    .use(remarkHtml, { sanitize: false })
    .process(content)

  const rawHtml = remarkResult.toString()

  // Step 2: convert mermaid code blocks to div.mermaid
  // We keep entities escaped so DOMPurify doesn't mangle the content.
  const withMermaidDivs = rawHtml.replace(
    /<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g,
    (_, code: string) => `<div class="mermaid">${code.trim()}</div>`
  )

  // Step 3: rehype applies syntax highlighting to other code blocks
  const highlightedResult = await rehype()
    .use(rehypeHighlight, { detect: true })
    .process(withMermaidDivs)

  const highlightedHtml = highlightedResult.toString()

  // Step 4: sanitize, allowing data-* attrs needed by mermaid
  const sanitizedHtml = DOMPurify.sanitize(highlightedHtml, {
    ADD_TAGS: ['span'],
    ADD_ATTR: ['class'],
  })

  // Step 5: Final pass - unescape HTML entities ONLY inside mermaid divs
  // so the mermaid client-side library gets the raw diagram code.
  return sanitizedHtml.replace(
    /<div class="mermaid">([\s\S]*?)<\/div>/g,
    (_, code: string) => `<div class="mermaid">${unescapeHtmlEntities(code)}</div>`
  )
}
