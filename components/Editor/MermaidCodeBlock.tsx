'use client'

import { useEffect, useRef } from 'react'
import { NodeViewWrapper, NodeViewContent, ReactNodeViewRenderer } from '@tiptap/react'
import CodeBlock from '@tiptap/extension-code-block'
import type { NodeViewProps } from '@tiptap/react'

function MermaidNodeView({ node }: NodeViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!containerRef.current) return
    const code = node.textContent
    if (!code.trim()) return

    const isDark = document.documentElement.classList.contains('dark')
    const id = 'mermaid-' + Math.random().toString(36).slice(2)

    import('mermaid').then((mod) => {
      const mermaid = mod.default
      mermaid.initialize({
        startOnLoad: false,
        theme: isDark ? 'dark' : 'default',
        securityLevel: 'loose',
      })
      mermaid.render(id, code).then(({ svg }) => {
        if (containerRef.current) {
          containerRef.current.innerHTML = svg
          containerRef.current.className = 'mermaid-diagram'
        }
      }).catch((err: unknown) => {
        if (containerRef.current) {
          const msg = err instanceof Error ? err.message : 'Invalid diagram'
          containerRef.current.innerHTML = `<div class="mermaid-error">${msg}</div>`
          containerRef.current.className = ''
        }
      })
    })
  }, [node.textContent])

  return (
    <NodeViewWrapper>
      <div ref={containerRef} className="mermaid-diagram" contentEditable={false} />
      <NodeViewContent as="code" style={{ display: 'none' }} />
    </NodeViewWrapper>
  )
}

function DefaultCodeView({ node }: NodeViewProps) {
  const lang = node.attrs.language as string | null
  return (
    <NodeViewWrapper as="pre">
      <NodeViewContent as="code" className={lang ? `language-${lang}` : undefined} />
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
