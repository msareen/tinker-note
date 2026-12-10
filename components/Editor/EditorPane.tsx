'use client'

import { useRef, useEffect } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { html } from '@codemirror/lang-html'
import { EditorView, placeholder as cmPlaceholder } from '@codemirror/view'
import { oneDark } from '@codemirror/theme-one-dark'

// Chrome override so CodeMirror matches the app theme tokens instead of
// oneDark's own background; syntax colors still come from the base theme.
const themeChrome = EditorView.theme({
  '&': { backgroundColor: 'var(--bg)' },
  '.cm-gutters': { backgroundColor: 'var(--bg)', borderRight: '1px solid var(--border)' },
  '.cm-activeLine': { backgroundColor: 'rgba(var(--accent-rgb), 0.06)' },
  '.cm-activeLineGutter': { backgroundColor: 'rgba(var(--accent-rgb), 0.06)' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'rgba(var(--accent-rgb), 0.20)',
  },
})

interface Props {
  value: string
  onChange: (value: string) => void
  onViewReady?: (view: EditorView) => void
  fontSize?: number
  darkMode?: boolean
  placeholder?: string
  spellCheck?: boolean
  /** Syntax to highlight; Markdown unless told otherwise. */
  language?: 'markdown' | 'html'
}

export default function EditorPane({ value, onChange, onViewReady, fontSize = 14, darkMode = false, placeholder, spellCheck = true, language = 'markdown' }: Props) {
  const viewRef = useRef<EditorView | null>(null)

  return (
    <div className="h-full overflow-auto" style={{ fontSize }}>
      <CodeMirror
        value={value}
        height="100%"
        extensions={[
          language === 'html' ? html() : markdown(),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ spellcheck: spellCheck ? 'true' : 'false' }),
          ...(placeholder ? [cmPlaceholder(placeholder)] : []),
          themeChrome,
        ]}
        theme={darkMode ? oneDark : 'light'}
        onChange={onChange}
        onCreateEditor={(view) => {
          viewRef.current = view
          onViewReady?.(view)
        }}
        style={{ height: '100%', fontSize }}
        basicSetup={{
          lineNumbers: false,
          foldGutter: false,
          highlightActiveLine: true,
          autocompletion: false,
        }}
      />
    </div>
  )
}
