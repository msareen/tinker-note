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
  // Step 1: remark converts markdown → HTML string
  const remarkResult = await remark()
    .use(remarkGfm)
    .use(remarkHtml, { sanitize: false })
    .process(content)

  const rawHtml = remarkResult.toString()

  // Step 2: rehype applies syntax highlighting to code blocks
  const highlightedResult = await rehype()
    .use(rehypeHighlight, { detect: true })
    .process(rawHtml)

  const highlightedHtml = highlightedResult.toString()

  // Step 3: sanitize, allowing data-* attrs needed by mermaid
  const sanitized = DOMPurify.sanitize(highlightedHtml, {
    ADD_TAGS: ['span'],
    ADD_ATTR: ['class'],
  })

  // Step 4: convert mermaid code blocks to div.mermaid for client-side rendering
  return sanitized.replace(
    /<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g,
    (_, code: string) => `<div class="mermaid">${unescapeHtmlEntities(code)}</div>`
  )
}
