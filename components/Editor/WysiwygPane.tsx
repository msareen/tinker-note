'use client'

import { useEffect, useRef } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from 'tiptap-markdown'

interface Props {
  content: string
  onChange: (markdown: string) => void
  fontSize: number
}

export default function WysiwygPane({ content, onChange, fontSize }: Props) {
  const isExternalUpdate = useRef(false)

  const editor = useEditor({
    extensions: [StarterKit, Markdown],
    content,
    onUpdate: ({ editor }) => {
      if (isExternalUpdate.current) return
      onChange(editor.storage.markdown.getMarkdown())
    },
  })

  // Sync content when active tab changes
  useEffect(() => {
    if (!editor) return
    const current = editor.storage.markdown.getMarkdown()
    if (current !== content) {
      isExternalUpdate.current = true
      editor.commands.setContent(content)
      isExternalUpdate.current = false
    }
  }, [content, editor])

  return (
    <EditorContent
      editor={editor}
      style={{ fontSize }}
      className="wysiwyg-editor h-full overflow-auto px-6 py-4"
    />
  )
}
