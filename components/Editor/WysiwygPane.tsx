'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import { handlePastedFiles } from '@/src/host'
import { mediaUrlToRef, mediaUrl as canonicalMediaUrl } from '@/lib/backend/mediaUrl'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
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
import { ResizableImage } from './ResizableImage'
import { TabIndent } from './TabIndent'
import WysiwygToolbar from './WysiwygToolbar'
import { setActiveEditor } from '@/lib/activeEditor'
import {
  extractRawFrontmatter,
  parseContent,
  normalizeNewlines,
  resolveMediaRefs,
  restoreMediaRefs,
} from '@/lib/editorMarkdown'
import { ImageSizePreset } from '@/lib/imageSizePresets'
import { useMediaUpload } from '@/hooks/useMediaUpload'
import { MEDIA_SRC_ATTR } from '@/lib/crypto/mediaBlobCache'
import type { MediaEntry } from '@/types/api'
import { Presence } from '@/lib/presence'

interface Props {
  path: string
  content: string
  onChange: (markdown: string) => void
  fontSize: number
  placeholder?: string
  spellCheck?: boolean
}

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
      // The canonical URL, not necessarily what's actually painted — an
      // encrypted image's real `src` may be a blob: URL by now (see
      // lib/crypto/mediaBlobCache.ts's module doc).
      const img = target as HTMLImageElement
      const src = img.getAttribute(MEDIA_SRC_ATTR) || img.getAttribute('src') || ''
      setContextMenu({ x: e.clientX, y: e.clientY, src })
    }
    el.addEventListener('contextmenu', handler, true)
    return () => el.removeEventListener('contextmenu', handler, true)
  }, [])

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    const target = e.target as HTMLElement
    if (target.tagName !== 'IMG') return
    const img = target as HTMLImageElement
    longPressSrc.current = img.getAttribute(MEDIA_SRC_ATTR) || img.getAttribute('src') || ''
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
    const mediaSrc = mediaUrlToRef(contextMenu.src) ?? contextMenu.src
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
    const url = canonicalMediaUrl(entry.filename)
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
      // Pasted media goes through the host: the web host uploads and inserts
      // (below); a desktop host can store the file itself instead.
      void handlePastedFiles(files, {
        upload: (picked) => uploadFiles(picked, (entry) => handleMediaInsert(entry)),
        insert: handleMediaInsert,
      })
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
            className="absolute pointer-events-none select-none text-muted"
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

        <Presence value={contextMenu}>{(contextMenu) => (
          <div
            className="anim-menu fixed z-[100] bg-[var(--bg)] border border-[var(--border)] rounded-md shadow-lg py-1 text-sm min-w-[140px]"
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
        )}</Presence>
      </div>
    </div>
  )
}
