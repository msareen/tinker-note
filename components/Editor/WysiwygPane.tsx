'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import matter from 'gray-matter'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import Underline from '@tiptap/extension-underline'
import TextAlign from '@tiptap/extension-text-align'
import Highlight from '@tiptap/extension-highlight'
import { TextStyle } from '@tiptap/extension-text-style'
import Color from '@tiptap/extension-color'
import Link from '@tiptap/extension-link'
import { TableKit } from '@tiptap/extension-table'
import { AudioBlock } from './AudioBlock'
import { MermaidCodeBlock } from './MermaidCodeBlock'
import WysiwygToolbar from './WysiwygToolbar'
import { setActiveEditor } from '@/lib/activeEditor'
import { IMAGE_EXTS, AUDIO_EXTS, VIDEO_EXTS, TEXT_EXTS } from '@/lib/markdown'
import { ImageSizePreset } from '@/lib/imageSizePresets'
import { useMediaUpload } from '@/hooks/useMediaUpload'
import type { MediaEntry } from '@/types/api'

const ResizableImage = Image.extend({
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
      img.src = node.attrs.src || ''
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
          img.src = updatedNode.attrs.src || ''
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

interface Props {
  path: string
  content: string
  onChange: (markdown: string) => void
  fontSize: number
  placeholder?: string
  spellCheck?: boolean
}

function extractRawFrontmatter(raw: string): string {
  if (!raw.startsWith('---')) return ''
  const end = raw.indexOf('\n---', 3)
  if (end === -1) return ''
  return raw.slice(0, end + 4) + '\n'
}

function parseContent(raw: string) {
  try {
    const parsed = matter(raw)
    return { data: parsed.data, body: parsed.content.replace(/^\n/, '') }
  } catch {
    return { data: {}, body: raw }
  }
}

function normalizeNewlines(s: string) {
  return s.trim().replace(/\n{3,}/g, '\n\n')
}

/**
 * Before passing markdown to TipTap, resolve `media://` refs to real API URLs.
 * For images with a stored width (|w:NNN) or legacy size preset (|small/medium/large),
 * emit an <img> HTML tag so TipTap's Image node picks up the width attribute.
 */
function resolveMediaRefs(md: string): string {
  return md.replace(
    /(!|)\[([^\]]*)\]\(media:\/\/([^)]+)\)/g,
    (match, isImg, label, f) => {
      const isActuallyImage = IMAGE_EXTS.test(f)
      const encoded = encodeURIComponent(f)
      const url = `/api/media?path=${encoded}`

      if (isActuallyImage) {
        const parts = label.split('|')
        const cleanAlt = parts[0]
        const sizePart = parts[1]

        let width: number | null = null
        if (sizePart) {
          if (sizePart.startsWith('w:')) {
            width = parseInt(sizePart.slice(2), 10) || null
          } else {
            width = ImageSizePreset[sizePart.toLowerCase() as keyof typeof ImageSizePreset] ?? null
          }
        }

        if (width) {
          return `<img src="${url}" alt="${cleanAlt}" width="${width}" style="max-width:100%;height:auto;display:block;margin:1em 0">`
        }
        return `![${cleanAlt}](${url})`
      }
      if (AUDIO_EXTS.test(f)) {
        // Convert to HTML block for the AudioBlock extension
        return `<audio controls src="${url}" data-title="${label}" preload="metadata" style="width:100%;max-width:600px;display:block;margin:0.5rem 0"></audio>`
      }
      if (VIDEO_EXTS.test(f)) {
        return `<video controls src="${url}" data-title="${label}" preload="metadata" style="width:100%;max-width:600px;display:block;margin:0.5rem 0"></video>`
      }
      if (TEXT_EXTS.test(f)) {
        return label.split('|')[0] || f
      }
      return `[${label}](${url})`
    }
  )
}

/**
 * Before writing back to the store, convert API URLs back to `media://` refs.
 */
function restoreMediaRefs(md: string): string {
  return md
    .replace(
      /!\[([^\]]*)\]\(\/api\/media\?path=([^)]+)\)/g,
      (_, altAndSize, f) => `![${altAndSize}](media://${decodeURIComponent(f)})`
    )
    .replace(
      /\[([^\]]*)\]\(\/api\/media\?path=([^)]+)\)/g,
      (_, t, f) => `[${t}](media://${decodeURIComponent(f)})`
    )
}

const TabIndent = Extension.create({
  name: 'tabIndent',
  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (this.editor.isActive('listItem')) return false
        return this.editor.commands.insertContent('  ')
      },
    }
  },
})

export default function WysiwygPane({ path, content, onChange, fontSize, placeholder, spellCheck = true }: Props) {
  const isExternalUpdate = useRef(false)
  const rawFrontmatterRef = useRef(extractRawFrontmatter(content))
  const lastPathRef = useRef<string | null>(null)
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressSrc = useRef<string>('')
  const containerRef = useRef<HTMLDivElement>(null)
  const floatingUploadRef = useRef<HTMLInputElement>(null)

  const { body } = parseContent(content)
  const [isEditorEmpty, setIsEditorEmpty] = useState(!body.trim())
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; src: string } | null>(null)
  const [floatingBtn, setFloatingBtn] = useState<{ top: number; left: number } | null>(null)
  const { uploadFiles } = useMediaUpload()
  const handleFilePasteRef = useRef<(files: File[]) => void>(() => {})

  const updateFloatingBtn = useCallback((ed: { view: any; state: any }) => {
    const { state, view } = ed
    const { selection } = state
    const { $anchor, empty } = selection
    const isEmptyParagraph =
      empty &&
      $anchor.depth === 1 &&
      $anchor.parent.isTextblock &&
      !$anchor.parent.type.spec.code &&
      $anchor.parent.childCount === 0
    if (isEmptyParagraph && containerRef.current) {
      const coords = view.coordsAtPos($anchor.pos)
      const rect = containerRef.current.getBoundingClientRect()
      setFloatingBtn({
        top: coords.top - rect.top + containerRef.current.scrollTop,
        left: coords.left - rect.left + containerRef.current.scrollLeft,
      })
    } else {
      setFloatingBtn(null)
    }
  }, [])

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    // @ts-ignore
    contentType: 'markdown',
    editorProps: {
      attributes: {
        spellcheck: spellCheck ? 'true' : 'false',
      },
      handlePaste: (_view, event) => {
        const items = (event as ClipboardEvent).clipboardData?.items
        if (!items) return false
        const files: File[] = []
        for (const item of Array.from(items)) {
          if (item.kind !== 'file') continue
          const f = item.getAsFile()
          if (!f) continue
          if (
            f.type.startsWith('image/') ||
            f.type.startsWith('audio/') ||
            f.type.startsWith('video/') ||
            /\.(heic|heif)$/i.test(f.name)
          ) {
            files.push(f)
          }
        }
        if (!files.length) return false
        handleFilePasteRef.current(files)
        return true
      },
    },
    onCreate: ({ editor }) => {
      editor.view.dom.setAttribute('spellcheck', spellCheck ? 'true' : 'false')
    },
    extensions: [
      StarterKit.configure({ codeBlock: false, underline: false, link: false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      MermaidCodeBlock,
      ResizableImage,
      AudioBlock,
      Markdown,
      TabIndent,
      Underline,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Highlight.configure({ multicolor: true }),
      TextStyle,
      Color,
      Link.configure({ openOnClick: false }),
      TableKit.configure({ table: { resizable: false } }),
    ],
    content: resolveMediaRefs(body),
    onUpdate: ({ editor }) => {
      if (isExternalUpdate.current) return
      const markdown = editor.getMarkdown()
      setIsEditorEmpty(!markdown.trim())
      onChange(rawFrontmatterRef.current + restoreMediaRefs(markdown))
      updateFloatingBtn(editor)
    },
    onSelectionUpdate: ({ editor }) => {
      updateFloatingBtn(editor)
    },
    onBlur: () => setFloatingBtn(null),
  })

  useEffect(() => {
    if (!editor) return
    editor.view.dom.setAttribute('spellcheck', spellCheck ? 'true' : 'false')
  }, [editor, spellCheck])

  // Sync content when active file changes
  useEffect(() => {
    if (!editor) return
    const { body: newBody } = parseContent(content)
    rawFrontmatterRef.current = extractRawFrontmatter(content)
    const isNewFile = path !== lastPathRef.current
    lastPathRef.current = path

    if (isNewFile) {
      queueMicrotask(() => {
        isExternalUpdate.current = true
        editor.commands.setContent(resolveMediaRefs(newBody), { contentType: 'markdown' })
        isExternalUpdate.current = false
      })
      return
    }

    const current = editor.getMarkdown()
    if (normalizeNewlines(current) !== normalizeNewlines(newBody)) {
      queueMicrotask(() => {
        isExternalUpdate.current = true
        editor.commands.setContent(resolveMediaRefs(newBody), { contentType: 'markdown' })
        isExternalUpdate.current = false
      })
    }
  }, [content, editor, path])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target.tagName !== 'IMG') return
      e.preventDefault()
      const src = (target as HTMLImageElement).getAttribute('src') || ''
      setContextMenu({ x: e.clientX, y: e.clientY, src })
    }
    el.addEventListener('contextmenu', handler, true)
    return () => el.removeEventListener('contextmenu', handler, true)
  }, [])

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    const target = e.target as HTMLElement
    if (target.tagName !== 'IMG') return
    longPressSrc.current = (target as HTMLImageElement).getAttribute('src') || ''
    const touch = e.touches[0]
    longPressTimer.current = setTimeout(() => {
      setContextMenu({ x: touch.clientX, y: touch.clientY, src: longPressSrc.current })
    }, 500)
  }, [])

  const handleTouchEnd = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
  }, [])

  const setImageSize = useCallback((sizeName: string) => {
    if (!editor || !contextMenu) return
    const pixels = ImageSizePreset[sizeName as keyof typeof ImageSizePreset]
    if (!pixels) return

    const currentMd = editor.getMarkdown()
    const mediaSrc = contextMenu.src.startsWith('/api/media?path=')
      ? `media://${decodeURIComponent(contextMenu.src.slice('/api/media?path='.length))}`
      : contextMenu.src
    const escapedSrc = mediaSrc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

    const newMd = currentMd.replace(
      new RegExp(`!\\[([^\\]]*)\\]\\(${escapedSrc}\\)`),
      (_: string, oldAlt: string) =>
        `![${oldAlt.split('|')[0]}|w:${pixels}](${mediaSrc})`
    )

    if (newMd !== currentMd) {
      editor.commands.setContent(resolveMediaRefs(newMd), { contentType: 'markdown' })
    }
    setContextMenu(null)
  }, [editor, contextMenu])

  const handleMediaInsert = useCallback((entry: MediaEntry) => {
    if (!editor) return
    const url = `/api/media?path=${encodeURIComponent(entry.filename)}`
    let html: string
    if (entry.type.startsWith('image/')) {
      html = `<img src="${url}" alt="${entry.name}">`
    } else if (entry.type.startsWith('audio/')) {
      html = `<audio controls src="${url}" data-title="${entry.name}" preload="metadata" style="width:100%;max-width:600px;display:block;margin:0.5rem 0"></audio>`
    } else if (entry.type.startsWith('video/')) {
      html = `<video controls src="${url}" data-title="${entry.name}" preload="metadata" style="width:100%;max-width:600px;display:block;margin:0.5rem 0"></video>`
    } else {
      html = `<a href="${url}">${entry.name}</a>`
    }
    editor.chain().focus().insertContent(html).run()
  }, [editor])

  useEffect(() => {
    handleFilePasteRef.current = (files: File[]) => {
      void uploadFiles(files, (entry) => handleMediaInsert(entry))
    }
  }, [uploadFiles, handleMediaInsert])

  const handleFloatingUploadSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    if (!files.length) return
    await uploadFiles(files, (entry) => handleMediaInsert(entry))
    if (floatingUploadRef.current) floatingUploadRef.current.value = ''
  }, [uploadFiles, handleMediaInsert])

  const handleAiAccept = useCallback((resultMarkdown: string) => {
    if (!editor) return
    // Do NOT use isExternalUpdate here — let onUpdate fire naturally so the
    // accept is recorded in ProseMirror's undo history (Ctrl/Cmd+Z works).
    // onUpdate → restoreMediaRefs(editor.getMarkdown()) → onChange handles saving.
    editor.commands.setContent(resolveMediaRefs(resultMarkdown), { contentType: 'markdown' })
  }, [editor])

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [contextMenu])

  useEffect(() => {
    if (!editor) return
    setActiveEditor({ editor, onAccept: handleAiAccept })
    return () => {
      setActiveEditor(null)
    }
  }, [editor, handleAiAccept])

  return (
    <div className="view-pane flex-1 flex flex-col overflow-hidden">
      {editor && (
        <WysiwygToolbar editor={editor} onMediaInsert={handleMediaInsert} />
      )}
      <div
        ref={containerRef}
        className="flex-1 overflow-y-auto relative"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchMove={handleTouchEnd}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && editor) {
            e.preventDefault()
            editor.chain().focus().selectAll().run()
          }
        }}
      >
        {isEditorEmpty && placeholder && (
          <span
            className="absolute pointer-events-none select-none text-gray-400"
            style={{ top: '1.5rem', left: '2rem', fontSize }}
          >
            {placeholder}
          </span>
        )}
        <EditorContent
          editor={editor}
          style={{ fontSize }}
          className="wysiwyg-editor"
        />

        {/* Hidden input for floating "+" button upload */}
        <input
          ref={floatingUploadRef}
          type="file"
          accept="image/*,audio/*,video/*,.heic,.heif"
          multiple
          className="hidden"
          onChange={handleFloatingUploadSelect}
        />

        {floatingBtn && (
          <button
            className="absolute z-[1] flex items-center justify-center w-6 h-6 rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--icon-muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] -translate-x-8 -translate-y-[8px]"
            style={{ top: floatingBtn.top, left: floatingBtn.left, lineHeight: '1', fontSize: '16px' }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => floatingUploadRef.current?.click()}
            title="Add media"
          >
            <span style={{ transform: 'translateY(-2px)', display: 'inline-block' }}>+</span>
          </button>
        )}


      {contextMenu && (
        <div
          className="fixed z-[100] bg-[var(--bg)] border border-[var(--border)] rounded-md shadow-lg py-1 text-sm min-w-[140px]"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 text-[var(--icon-muted)] text-[10px] uppercase font-bold tracking-wider">
            Image Size
          </div>
          {Object.keys(ImageSizePreset).filter(k => isNaN(Number(k))).map((size) => (
            <button
              key={size}
              onClick={() => setImageSize(size)}
              className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)] capitalize"
            >
              {size} <span className="text-[var(--icon-muted)] text-xs">({ImageSizePreset[size as keyof typeof ImageSizePreset]}px)</span>
            </button>
          ))}
        </div>
      )}
      </div>
    </div>
  )
}
