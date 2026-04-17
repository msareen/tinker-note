'use client'

import { useRef, useEffect } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { EditorView, placeholder as cmPlaceholder } from '@codemirror/view'
import { oneDark } from '@codemirror/theme-one-dark'

interface Props {
  value: string
  onChange: (value: string) => void
  onViewReady?: (view: EditorView) => void
  fontSize?: number
  darkMode?: boolean
  placeholder?: string
  spellCheck?: boolean
}

export default function EditorPane({ value, onChange, onViewReady, fontSize = 14, darkMode = false, placeholder, spellCheck = true }: Props) {
  const viewRef = useRef<EditorView | null>(null)

  return (
    <div className="h-full overflow-auto" style={{ fontSize }}>
      <CodeMirror
        value={value}
        height="100%"
        extensions={[
          markdown(),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ spellcheck: spellCheck ? 'true' : 'false' }),
          ...(placeholder ? [cmPlaceholder(placeholder)] : []),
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
