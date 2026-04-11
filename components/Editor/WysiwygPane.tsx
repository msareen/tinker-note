'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import matter from 'gray-matter'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import Image from '@tiptap/extension-image'
import { AudioBlock } from './AudioBlock'
import { MermaidCodeBlock } from './MermaidCodeBlock'
import { IMAGE_EXTS, AUDIO_EXTS, VIDEO_EXTS, TEXT_EXTS } from '@/lib/markdown'

interface Props {
  path: string
  content: string
  onChange: (markdown: string) => void
  fontSize: number
  placeholder?: string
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
 * We keep the markdown syntax exactly as is, including ![alt|size].
 * The Markdown extension will parse this and put "alt|size" into the alt attribute.
 */
function resolveMediaRefs(md: string): string {
  return md.replace(
    /(!|)\[([^\]]*)\]\(media:\/\/([^)]+)\)/g,
    (match, isImg, label, f) => {
      const isActuallyImage = IMAGE_EXTS.test(f)
      const encoded = encodeURIComponent(f)
      const url = `/api/media?path=${encoded}`

      if (isActuallyImage) {
        return `![${label}](${url})`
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

export default function WysiwygPane({ path, content, onChange, fontSize, placeholder }: Props) {
  const isExternalUpdate = useRef(false)
  const rawFrontmatterRef = useRef(extractRawFrontmatter(content))
  const lastPathRef = useRef<string | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number, y: number, src: string, currentSize: string } | null>(null)

  const { body } = parseContent(content)
  const [isEditorEmpty, setIsEditorEmpty] = useState(!body.trim())

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    // @ts-ignore
    contentType: 'markdown',
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      MermaidCodeBlock,
      Image,
      AudioBlock,
      Markdown,
      TabIndent,
    ],
    content: resolveMediaRefs(body),
    onUpdate: ({ editor }) => {
      if (isExternalUpdate.current) return
      const markdown = editor.getMarkdown()
      setIsEditorEmpty(!markdown.trim())
      onChange(rawFrontmatterRef.current + restoreMediaRefs(markdown))
    },
  })

  // Close context menu on click elsewhere
  useEffect(() => {
    const handleGlobalClick = () => setContextMenu(null)
    window.addEventListener('click', handleGlobalClick)
    return () => window.removeEventListener('click', handleGlobalClick)
  }, [])

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    if (!editor) return
    const target = e.target as HTMLElement
    if (target.tagName === 'IMG') {
      e.preventDefault()
      // Use getAttribute (raw relative URL) not .src (browser-normalized absolute URL)
      // so it matches node.attrs.src stored by ProseMirror.
      const src = (target as HTMLImageElement).getAttribute('src') || ''
      // Find the image node in the doc by its src to read the current alt/size
      let currentSize = 'medium'
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'image' && node.attrs.src === src) {
          const parts = (node.attrs.alt || '').split('|')
          currentSize = (parts[1] || 'medium').toLowerCase()
          return false
        }
      })
      setContextMenu({ x: e.clientX, y: e.clientY, src, currentSize })
    }
  }, [editor])

  const setImageSize = (size: string) => {
    if (!editor || !contextMenu) return
    const { src } = contextMenu

    // Avoid ProseMirror transactions (setNodeMarkup / replaceWith) — the block-level
    // Image node fails content-match validation every time. Instead, patch the
    // markdown string and re-set the editor content, exactly as file loads do.
    const markdown = editor.getMarkdown()
    const newMarkdown = markdown.replace(
      /!\[([^\]]*)\]\(([^)]+)\)/g,
      (match, alt, imgSrc) => {
        if (imgSrc !== src) return match
        const baseAlt = alt.split('|')[0]
        const newAlt = size === 'medium' ? baseAlt : `${baseAlt}|${size}`
        return `![${newAlt}](${imgSrc})`
      }
    )

    if (newMarkdown !== markdown) {
      isExternalUpdate.current = true
      editor.commands.setContent(newMarkdown, { contentType: 'markdown' })
      isExternalUpdate.current = false
      onChange(rawFrontmatterRef.current + restoreMediaRefs(newMarkdown))
    }

    setContextMenu(null)
  }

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

  return (
    <div className="view-pane flex-1 overflow-y-auto relative" onContextMenu={handleContextMenu}>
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

      {contextMenu && (
        <div 
          className="fixed z-[100] bg-[var(--bg)] border border-[var(--border)] rounded-md shadow-lg py-1 text-sm min-w-[120px]"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 text-[var(--icon-muted)] text-[10px] uppercase font-bold tracking-wider">Image Size</div>
          {(['small', 'medium', 'large'] as const).map(size => (
            <button
              key={size}
              onClick={() => setImageSize(size)}
              className={`w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)] flex items-center justify-between ${contextMenu.currentSize === size ? 'text-[var(--accent)] font-medium' : ''}`}
            >
              <span className="capitalize">{size}</span>
              {contextMenu.currentSize === size && <span className="text-xs">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
