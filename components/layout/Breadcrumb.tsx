'use client'

import { useEditorStore } from '@/store/editorStore'

export default function Breadcrumb() {
  const activeTabPath = useEditorStore((s) => s.activeTabPath)

  if (!activeTabPath) return null

  const parts = activeTabPath.split('/')

  return (
    <div className="flex items-center gap-1 px-4 py-1 text-sm text-gray-500 dark:text-gray-400 border-b border-[var(--border)] overflow-x-auto whitespace-nowrap">
      {parts.map((part, i) => {
        const isLast = i === parts.length - 1
        const displayName = isLast ? part.replace(/\.md$/, '') : part
        return (
          <span key={i} className="flex items-center gap-1">
            {i > 0 && <span>/</span>}
            <span className={isLast ? 'text-[var(--fg)]' : ''}>{displayName}</span>
          </span>
        )
      })}
    </div>
  )
}
