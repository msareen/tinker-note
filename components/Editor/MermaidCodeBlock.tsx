'use client'

import { useEffect, useRef, useState } from 'react'
import { NodeViewWrapper, NodeViewContent, ReactNodeViewRenderer } from '@tiptap/react'
import CodeBlock from '@tiptap/extension-code-block'
import type { NodeViewProps } from '@tiptap/react'

// Returns true only while the editor cursor is inside this specific node.
function useIsNodeFocused(
  editor: NodeViewProps['editor'],
  getPos: NodeViewProps['getPos'],
  node: NodeViewProps['node'],
) {
  const [isFocused, setIsFocused] = useState(false)
  const nodeRef = useRef(node)
  nodeRef.current = node

  useEffect(() => {
    const check = () => {
      if (typeof getPos !== 'function') { setIsFocused(false); return }
      const pos = getPos()
      if (pos == null || pos < 0) { setIsFocused(false); return }
      // Always read nodeSize from the live document — the React prop lags one render behind
      const { doc, selection } = editor.state
      const currentNode = doc.nodeAt(pos)
      if (!currentNode) { setIsFocused(false); return }
      const { from } = selection
      setIsFocused(from > pos && from < pos + currentNode.nodeSize)
    }
    check()
    editor.on('selectionUpdate', check)
    editor.on('transaction', check)
    return () => {
      editor.off('selectionUpdate', check)
      editor.off('transaction', check)
    }
  }, [editor, getPos])

  return isFocused
}

function MermaidNodeView({ node, editor, getPos }: NodeViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const isFocused = useIsNodeFocused(editor, getPos, node)

  // Render (or re-render) the SVG only after the cursor leaves the block.
  useEffect(() => {
    if (isFocused) return
    if (!containerRef.current) return
    const code = node.textContent
    if (!code.trim()) {
      containerRef.current.innerHTML = ''
      return
    }

    const isDark = ['dark', 'obsidian', 'high-contrast'].some((c) => document.documentElement.classList.contains(c))
    const id = 'mermaid-' + Math.random().toString(36).slice(2)

    import('mermaid').then((mod) => {
      const mermaid = mod.default
      mermaid.initialize({ startOnLoad: false, theme: isDark ? 'dark' : 'default', securityLevel: 'strict' })
      mermaid.render(id, code).then(({ svg }) => {
        if (containerRef.current) containerRef.current.innerHTML = svg
      }).catch(() => {
        if (containerRef.current) {
          containerRef.current.innerHTML = `<div class="mermaid-error">⚠ Invalid diagram</div>`
        }
      })
    })
  }, [node.textContent, isFocused])

  const enterNode = () => {
    if (typeof getPos !== 'function') return
    const pos = getPos()
    if (pos == null) return
    editor.chain().focus().setTextSelection(pos + 1).run()
  }

  return (
    <NodeViewWrapper>
      {/* Rendered diagram — visible when cursor is outside */}
      <div
        ref={containerRef}
        contentEditable={false}
        className="mermaid-diagram"
        style={{ display: isFocused ? 'none' : undefined, cursor: 'text' }}
        onClick={enterNode}
      />
      {/* Raw editable code — visible only while cursor is inside */}
      <pre style={{ display: isFocused ? undefined : 'none' }}>
        <NodeViewContent as={'code' as any} className="language-mermaid" />
      </pre>
    </NodeViewWrapper>
  )
}

function DefaultCodeView({ node }: NodeViewProps) {
  const lang = node.attrs.language as string | null
  return (
    <NodeViewWrapper as="pre">
      <NodeViewContent as={'code' as any} className={lang ? `language-${lang}` : undefined} />
    </NodeViewWrapper>
  )
}

export const MermaidCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer((props: NodeViewProps) => {
      if (props.node.attrs.language === 'mermaid') {
        return <MermaidNodeView {...props} />
      }
      return <DefaultCodeView {...props} />
    })
  },
})
