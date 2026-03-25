'use client'

import type { EditorView } from '@codemirror/view'

interface Props {
  editorView: EditorView | null
}

type InsertFn = (view: EditorView) => void

function wrapSelection(view: EditorView, before: string, after: string = before) {
  const { state } = view
  const { from, to } = state.selection.main
  const selected = state.sliceDoc(from, to)
  const newText = selected ? `${before}${selected}${after}` : `${before}text${after}`
  view.dispatch({
    changes: { from, to, insert: newText },
    selection: { anchor: from + before.length, head: from + before.length + (selected || 'text').length },
  })
  view.focus()
}

function insertLine(view: EditorView, text: string) {
  const { state } = view
  const { from } = state.selection.main
  const line = state.doc.lineAt(from)
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: text + state.sliceDoc(line.from, line.to).replace(/^#+\s*/, '') },
  })
  view.focus()
}

function insertAtCursor(view: EditorView, text: string) {
  const { state } = view
  const { from } = state.selection.main
  view.dispatch({
    changes: { from, insert: text },
    selection: { anchor: from + text.length },
  })
  view.focus()
}

const toolbarItems: { label: string; title: string; action: InsertFn }[] = [
  {
    label: 'B',
    title: 'Bold (Ctrl+B)',
    action: (v) => wrapSelection(v, '**'),
  },
  {
    label: 'I',
    title: 'Italic (Ctrl+I)',
    action: (v) => wrapSelection(v, '*'),
  },
  {
    label: 'H1',
    title: 'Heading 1',
    action: (v) => insertLine(v, '# '),
  },
  {
    label: 'H2',
    title: 'Heading 2',
    action: (v) => insertLine(v, '## '),
  },
  {
    label: 'H3',
    title: 'Heading 3',
    action: (v) => insertLine(v, '### '),
  },
  {
    label: '🔗',
    title: 'Link (Ctrl+K)',
    action: (v) => {
      const url = prompt('URL:') ?? 'url'
      wrapSelection(v, '[', `](${url})`)
    },
  },
  {
    label: '`…`',
    title: 'Inline code',
    action: (v) => wrapSelection(v, '`'),
  },
  {
    label: '```',
    title: 'Code block',
    action: (v) => insertAtCursor(v, '\n```\ncode\n```\n'),
  },
  {
    label: '⊞',
    title: 'Table',
    action: (v) => insertAtCursor(v, '\n| Col 1 | Col 2 | Col 3 |\n| ----- | ----- | ----- |\n| Cell  | Cell  | Cell  |\n'),
  },
  {
    label: '☑',
    title: 'Task list item',
    action: (v) => insertAtCursor(v, '- [ ] '),
  },
  {
    label: '—',
    title: 'Horizontal rule',
    action: (v) => insertAtCursor(v, '\n---\n'),
  },
]

export default function Toolbar({ editorView }: Props) {
  return (
    <div className="flex items-center gap-0.5 px-2 py-1 border-b border-[var(--border)] bg-[var(--sidebar-bg)] overflow-x-auto">
      {toolbarItems.map((item) => (
        <button
          key={item.label}
          title={item.title}
          onClick={() => editorView && item.action(editorView)}
          className="px-2 py-0.5 text-sm rounded hover:bg-[var(--tab-hover)] text-[var(--fg)] font-mono whitespace-nowrap"
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
