import Image from '@tiptap/extension-image'
import { resolveMediaRefs } from '@/lib/editorMarkdown'
import { applyMediaSrc } from '@/lib/crypto/mediaBlobCache'

export const ResizableImage = Image.extend({
  // inline: true so the node lives inside paragraphs — matching how @tiptap/markdown
  // parses images from markdown source.
  inline: true,
  group: 'inline',

  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: el => (el as HTMLElement).getAttribute('width') || null,
        renderHTML: attrs => attrs.width ? { width: attrs.width } : {},
      },
    }
  },

  // TipTap v3 Markdown extension API: renderMarkdown(node, helpers, context) => string
  renderMarkdown(node: any) {
    const src = node.attrs.src as string
    const alt = (node.attrs.alt || '') as string
    const width = node.attrs.width

    const mediaUrl = src.startsWith('/api/media?path=')
      ? `media://${decodeURIComponent(src.slice('/api/media?path='.length))}`
      : src

    // Embed pixel width in alt: "my photo|w:300"
    const altWithWidth = width ? `${alt}|w:${Math.round(Number(width))}` : alt
    return `![${altWithWidth}](${mediaUrl})`
  },

  // Custom NodeView with DOM-based drag handles.
  // We never call setNodeMarkup (which always fails content-match validation).
  // Instead, on mouseup we patch the markdown string and call setContent —
  // the same approach used for external content updates.
  addNodeView() {
    return ({ node, editor }: any) => {
      const wrapper = document.createElement('span')
      wrapper.style.cssText = 'display:inline-block;position:relative;line-height:0;'

      const img = document.createElement('img')
      // node.attrs.src / the markdown round-trip below both stay on the
      // canonical /api/media?path=... form always — only the actual painted
      // DOM element's src is ever swapped to a blob: URL for an encrypted
      // attachment. See lib/crypto/mediaBlobCache.ts's module doc.
      if (node.attrs.src) applyMediaSrc(img, node.attrs.src)
      img.alt = node.attrs.alt || ''
      img.style.cssText = 'max-width:100%;height:auto;display:block;margin:1em 0;'
      if (node.attrs.width) img.setAttribute('width', String(node.attrs.width))

      const handle = document.createElement('div')
      handle.setAttribute('data-resize-handle', '')
      handle.style.cssText = [
        'position:absolute',
        'bottom:4px',
        'right:4px',
        'width:10px',
        'height:10px',
        'background:var(--accent)',
        'border-radius:50%',
        'cursor:se-resize',
        'opacity:0',
        'transition:opacity 0.15s',
        'z-index:10',
      ].join(';')

      wrapper.addEventListener('mouseenter', () => { handle.style.opacity = '0.8' })
      wrapper.addEventListener('mouseleave', () => { handle.style.opacity = '0' })

      // Pinch-to-zoom resize (mobile)
      let pinchStartDist = 0
      let pinchStartWidth = 0

      wrapper.addEventListener('touchstart', (e: TouchEvent) => {
        if (e.touches.length !== 2) return
        e.preventDefault()
        const dx = e.touches[0].clientX - e.touches[1].clientX
        const dy = e.touches[0].clientY - e.touches[1].clientY
        pinchStartDist = Math.sqrt(dx * dx + dy * dy)
        pinchStartWidth = img.offsetWidth || Number(node.attrs.width) || 500
      }, { passive: false })

      wrapper.addEventListener('touchmove', (e: TouchEvent) => {
        if (e.touches.length !== 2) return
        e.preventDefault()
        const dx = e.touches[0].clientX - e.touches[1].clientX
        const dy = e.touches[0].clientY - e.touches[1].clientY
        const dist = Math.sqrt(dx * dx + dy * dy)
        img.style.width = Math.max(50, pinchStartWidth * (dist / pinchStartDist)) + 'px'
      }, { passive: false })

      wrapper.addEventListener('touchend', (e: TouchEvent) => {
        if (e.touches.length !== 0 || !pinchStartDist) return
        const finalW = Math.round(parseFloat(img.style.width) || img.offsetWidth || 500)
        img.style.width = ''
        pinchStartDist = 0

        const currentMd = editor.getMarkdown()
        const mediaSrc = node.attrs.src.startsWith('/api/media?path=')
          ? `media://${decodeURIComponent(node.attrs.src.slice('/api/media?path='.length))}`
          : node.attrs.src
        const escapedSrc = mediaSrc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const newMd = currentMd.replace(
          new RegExp(`!\\[([^\\]]*)\\]\\(${escapedSrc}\\)`),
          (_: string, oldAlt: string) => `![${oldAlt.split('|')[0]}|w:${finalW}](${mediaSrc})`
        )
        if (newMd !== currentMd) {
          editor.commands.setContent(resolveMediaRefs(newMd), { contentType: 'markdown' })
        }
      })

      handle.addEventListener('mousedown', (e: MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()

        const startX = e.clientX
        const startWidth = img.offsetWidth || Number(node.attrs.width) || 500

        handle.style.opacity = '1'

        const onMove = (e: MouseEvent) => {
          img.style.width = Math.max(50, startWidth + e.clientX - startX) + 'px'
        }

        const onUp = (e: MouseEvent) => {
          document.removeEventListener('mousemove', onMove)
          document.removeEventListener('mouseup', onUp)
          handle.style.opacity = '0'

          const finalW = Math.round(Math.max(50, startWidth + e.clientX - startX))

          // Persist width via markdown string swap — avoids setNodeMarkup entirely.
          // editor.getMarkdown() uses our renderMarkdown which restores media:// URLs.
          const currentMd = editor.getMarkdown()
          const mediaSrc = node.attrs.src.startsWith('/api/media?path=')
            ? `media://${decodeURIComponent(node.attrs.src.slice('/api/media?path='.length))}`
            : node.attrs.src
          const escapedSrc = mediaSrc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

          const newMd = currentMd.replace(
            new RegExp(`!\\[([^\\]]*)\\]\\(${escapedSrc}\\)`),
            (_: string, oldAlt: string) => `![${oldAlt.split('|')[0]}|w:${finalW}](${mediaSrc})`
          )

          if (newMd !== currentMd) {
            // setContent triggers onUpdate → onChange → debounced save. No transaction needed.
            editor.commands.setContent(resolveMediaRefs(newMd), { contentType: 'markdown' })
          }
        }

        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
      })

      wrapper.appendChild(img)
      wrapper.appendChild(handle)

      return {
        dom: wrapper,
        contentDOM: null,
        update: (updatedNode: any) => {
          if (updatedNode.type !== node.type) return false
          if (updatedNode.attrs.src) {
            applyMediaSrc(img, updatedNode.attrs.src)
          } else {
            img.src = ''
          }
          img.alt = updatedNode.attrs.alt || ''
          img.style.width = ''
          if (updatedNode.attrs.width) {
            img.setAttribute('width', String(updatedNode.attrs.width))
          } else {
            img.removeAttribute('width')
          }
          return true
        },
      }
    }
  },
})
