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
  void import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' })
    mermaid.run({ querySelector: '.mermaid' }).catch((err) => console.error('Mermaid run failed:', err))
  })
}
