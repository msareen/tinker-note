'use client'

import { useEffect, useRef } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from 'tiptap-markdown'
import matter from 'gray-matter'

interface Props {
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

export default function WysiwygPane({ content, onChange, fontSize }: Props) {
  const isExternalUpdate = useRef(false)
  const rawFrontmatterRef = useRef(extractRawFrontmatter(content))

  const { data: frontmatterData, body } = parseContent(content)
  const hasFrontmatter = Object.keys(frontmatterData).length > 0

  const editor = useEditor({
    extensions: [StarterKit, Markdown],
    content: body,
    onUpdate: ({ editor }) => {
      if (isExternalUpdate.current) return
      onChange(rawFrontmatterRef.current + editor.storage.markdown.getMarkdown())
    },
  })

  // Sync content when active tab changes
  useEffect(() => {
    if (!editor) return
    const { body: newBody } = parseContent(content)
    rawFrontmatterRef.current = extractRawFrontmatter(content)
    const current = editor.storage.markdown.getMarkdown()
    if (current !== newBody) {
      isExternalUpdate.current = true
      editor.commands.setContent(newBody)
      isExternalUpdate.current = false
    }
  }, [content, editor])

  return (
    <div className="view-pane flex-1 overflow-y-auto">
      {hasFrontmatter && (
        <div className="frontmatter-block">
          {Object.entries(frontmatterData).map(([key, value]) => (
            <div key={key} className="frontmatter-row">
              <span className="frontmatter-key">{key}:</span>
              <span className="frontmatter-value">
                {Array.isArray(value) ? value.join(', ') : String(value)}
              </span>
            </div>
          ))}
        </div>
      )}
      <EditorContent
        editor={editor}
        style={{ fontSize }}
        className="wysiwyg-editor"
      />
    </div>
  )
}
