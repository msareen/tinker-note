'use client'

import { useEffect, useRef } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from 'tiptap-markdown'
import matter from 'gray-matter'
import { MermaidCodeBlock } from './MermaidCodeBlock'

interface Props {
  path: string
  content: string
  onChange: (markdown: string) => void
  fontSize: number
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

export default function WysiwygPane({ path, content, onChange, fontSize }: Props) {
  const isExternalUpdate = useRef(false)
  const rawFrontmatterRef = useRef(extractRawFrontmatter(content))
  const lastPathRef = useRef<string | null>(null)

  const { body } = parseContent(content)

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      MermaidCodeBlock,
      Markdown,
      TabIndent,
    ],
    content: body,
    onUpdate: ({ editor }) => {
      if (isExternalUpdate.current) return
      onChange(rawFrontmatterRef.current + editor.storage.markdown.getMarkdown())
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
        editor.commands.setContent(newBody)
        isExternalUpdate.current = false
      })
      return
    }

    // Same file: only call setContent for meaningful content changes
    const current = editor.storage.markdown.getMarkdown()
    if (normalizeNewlines(current) !== normalizeNewlines(newBody)) {
      queueMicrotask(() => {
        isExternalUpdate.current = true
        editor.commands.setContent(newBody)
        isExternalUpdate.current = false
      })
    }
  }, [content, editor, path])

  return (
    <div className="view-pane flex-1 overflow-y-auto">
      <EditorContent
        editor={editor}
        style={{ fontSize }}
        className="wysiwyg-editor"
      />
    </div>
  )
}
