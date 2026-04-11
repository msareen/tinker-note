import { Node } from '@tiptap/core'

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

  addStorage() {
    return {
      markdown: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        serialize(state: any, node: any) {
          const src = node.attrs.src as string
          const title = node.attrs.title as string
          const mediaUrl = src.startsWith('/api/media?path=')
            ? `media://${decodeURIComponent(src.slice('/api/media?path='.length))}`
            : src
          state.write(`[${title || 'audio'}](${mediaUrl})`)
          state.closeBlock(node)
        },
        parse: {},
      },
    }
  },
})
