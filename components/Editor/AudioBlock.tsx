import { Node } from '@tiptap/core'
import { applyMediaSrc } from '@/lib/crypto/mediaBlobCache'

export const AUDIO_EXTS = /\.(mp3|ogg|wav|m4a|aac|flac)$/i

/**
 * TipTap block node that renders audio files as native <audio> players.
 *
 * Markdown storage format: [title](media://uuid.ext)
 * Resolved URL format:     /api/media?path=uuid.ext
 *
 * resolveMediaRefs() converts the markdown form to <audio> HTML before
 * passing to TipTap. This extension's parseHTML picks up the <audio> element
 * and creates an audioBlock node. On getMarkdown(), the serialize function
 * converts back to the canonical media:// link form.
 */
export const AudioBlock = Node.create({
  name: 'audioBlock',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: '' },
      title: { default: '' },
    }
  },

  parseHTML() {
    return [
      {
        tag: 'audio[src]',
        getAttrs: (el) => {
          const element = el as HTMLElement
          return {
            src: element.getAttribute('src') || '',
            title:
              element.getAttribute('data-title') ||
              element.getAttribute('title') ||
              '',
          }
        },
      },
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'audio',
      {
        controls: '',
        src: HTMLAttributes.src,
        'data-title': HTMLAttributes.title,
        preload: 'metadata',
        style: 'width:100%;max-width:600px;display:block;margin:0.5rem 0',
      },
    ]
  },

  // Custom NodeView so an encrypted attachment's actual <audio src> can be
  // swapped to a decrypted blob: URL — declarative renderHTML above gives no
  // hook to intercept src after ProseMirror sets it. node.attrs.src and the
  // markdown round-trip below both stay on the canonical
  // /api/media?path=... form always; only the painted DOM element's src
  // differs. See lib/crypto/mediaBlobCache.ts's module doc, and
  // components/Editor/ResizableImage.ts for the same pattern on images.
  addNodeView() {
    return ({ node }: any) => {
      const audio = document.createElement('audio')
      audio.controls = true
      audio.preload = 'metadata'
      audio.style.cssText = 'width:100%;max-width:600px;display:block;margin:0.5rem 0'
      if (node.attrs.title) audio.setAttribute('data-title', node.attrs.title)
      if (node.attrs.src) applyMediaSrc(audio, node.attrs.src)

      return {
        dom: audio,
        contentDOM: null,
        update: (updatedNode: any) => {
          if (updatedNode.type !== node.type) return false
          if (updatedNode.attrs.title) audio.setAttribute('data-title', updatedNode.attrs.title)
          if (updatedNode.attrs.src) {
            applyMediaSrc(audio, updatedNode.attrs.src)
          } else {
            audio.removeAttribute('src')
          }
          return true
        },
      }
    }
  },

  // TipTap v3 Markdown extension API: renderMarkdown(node, helpers, context) => string
  renderMarkdown(node: any) {
    const src = node.attrs.src as string
    const title = node.attrs.title as string
    const mediaUrl = src.startsWith('/api/media?path=')
      ? `media://${decodeURIComponent(src.slice('/api/media?path='.length))}`
      : src
    return `[${title || 'audio'}](${mediaUrl})`
  },
})
