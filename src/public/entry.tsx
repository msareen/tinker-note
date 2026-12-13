import { hydrateRoot } from 'react-dom/client'
import BlogSettings from '@/components/blog/BlogSettings'
import '../index.css'

/**
 * Progressive enhancement for the server-rendered public pages (blog,
 * discover, share). The pages ship as finished HTML; this script only wakes the
 * two interactive bits. No SPA, no router, no auth provider.
 */
document.querySelectorAll<HTMLElement>('[data-island="blog-settings"]').forEach((el) => {
  hydrateRoot(el, <BlogSettings />)
})

// Mermaid is heavy: load it only when the post actually has a diagram.
if (document.querySelector('.mermaid')) {
  void import('mermaid').then(async ({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' })
    // The server emits the diagram source as escaped text; read it back as text
    // and render it ourselves, so markup is never parsed from note content.
    let n = 0
    for (const el of document.querySelectorAll<HTMLElement>('.mermaid')) {
      const source = el.textContent ?? ''
      try {
        const { svg } = await mermaid.render(`mermaid-public-${n++}`, source)
        el.innerHTML = svg // Mermaid's own output, strict security level
      } catch (err) {
        console.error('Mermaid render failed:', err)
      }
    }
  })
}
