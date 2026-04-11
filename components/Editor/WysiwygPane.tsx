'use client'

import { useEffect, useRef, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import matter from 'gray-matter'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import Image from '@tiptap/extension-image'
import { AudioBlock, AUDIO_EXTS } from './AudioBlock'
import { MermaidCodeBlock } from './MermaidCodeBlock'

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

// Collapse 3+ newlines to 2 for equality checks — ignores blank-line-only differences
// so we don't trigger setContent just because raw markdown has extra blank lines.
function normalizeNewlines(s: string) {
  return s.trim().replace(/\n{3,}/g, '\n\n')
}

/**
 * Before passing markdown to TipTap, resolve `media://` refs to real API URLs
 * so the browser can actually fetch and display the media.
 */
function resolveMediaRefs(md: string): string {
  return md
    // Images: keep as markdown image syntax — TipTap Image extension renders them
    .replace(
      /!\[([^\]]*)\]\(media:\/\/([^)]+)\)/g,
      (_, alt, f) => `![${alt}](/api/media?path=${encodeURIComponent(f)})`
    )
    // Links: audio files → raw <audio> HTML block (parsed by AudioBlock extension);
    // other files → regular markdown link
    .replace(
      /\[([^\]]*)\]\(media:\/\/([^)]+)\)/g,
      (_, t, f) => {
        if (AUDIO_EXTS.test(f)) {
          return `<audio controls src="/api/media?path=${encodeURIComponent(f)}" data-title="${t}" preload="metadata" style="width:100%;max-width:600px;display:block;margin:0.5rem 0"></audio>`
        }
        return `[${t}](/api/media?path=${encodeURIComponent(f)})`
      }
    )
}

/**
 * Before writing back to the store, convert API URLs back to `media://` refs
 * so the canonical portable format is preserved in the stored markdown.
 */
function restoreMediaRefs(md: string): string {
  return md
    .replace(
      /!\[([^\]]*)\]\(\/api\/media\?path=([^)]+)\)/g,
      (_, alt, f) => `![${alt}](media://${decodeURIComponent(f)})`
    )
    .replace(
      /\[([^\]]*)\]\(\/api\/media\?path=([^)]+)\)/g,
      (_, t, f) => `[${t}](media://${decodeURIComponent(f)})`
    )
}

// Insert 2 spaces on Tab; let StarterKit handle Tab inside list items (indentation).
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

  const { body } = parseContent(content)
  const [isEditorEmpty, setIsEditorEmpty] = useState(!body.trim())

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    // @ts-ignore — TipTap v3 Markdown extension option
    contentType: 'markdown',
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      TaskList,
      TaskItem.configure({
        nested: true,
      }),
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

  // Sync content when active file changes or a meaningful server update arrives.
  // Uses path to detect file switches (always replace) vs same-file updates
  // (only replace when content differs beyond blank-line normalization, so that
  // empty paragraph nodes the user created in the editor aren't destroyed).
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

    // Same file: only call setContent for meaningful content changes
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
    <div className="view-pane flex-1 overflow-y-auto relative">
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
    </div>
  )
}
