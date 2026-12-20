import DOMPurify from 'isomorphic-dompurify'

/**
 * The last step for a print body, in the browser (after Mermaid's SVG and the
 * inlined images were added, which happens after the Markdown pipeline's own
 * sanitize) and again on the server before Chromium renders it. No script,
 * frames, forms, embeds, external resources or event handlers survive. A task
 * list's disabled checkboxes stay: with no form and no script they are only drawn.
 */
export function sanitizePrintBody(html: string): string {
  return DOMPurify.sanitize(html, {
    FORCE_BODY: true,
    FORBID_TAGS: ['script', 'iframe', 'frame', 'object', 'embed', 'form', 'button', 'textarea', 'select', 'link', 'meta', 'base', 'audio', 'video', 'source', 'track', 'foreignObject'],
    ALLOW_DATA_ATTR: false,
  })
}
