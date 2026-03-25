import { remark } from 'remark'
import remarkGfm from 'remark-gfm'
import remarkHtml from 'remark-html'
import { rehype } from 'rehype'
import rehypeHighlight from 'rehype-highlight'
import DOMPurify from 'isomorphic-dompurify'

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

  // Step 3: sanitize
  return DOMPurify.sanitize(highlightedHtml, {
    ADD_TAGS: ['span'],
    ADD_ATTR: ['class'],
  })
}
