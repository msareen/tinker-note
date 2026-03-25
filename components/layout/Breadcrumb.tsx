'use client'

import { useEditorStore } from '@/store/editorStore'

export default function Breadcrumb() {
  const activeTabPath = useEditorStore((s) => s.activeTabPath)

  if (!activeTabPath) return null

  const parts = activeTabPath.split('/')
  const filename = parts[parts.length - 1].replace(/\.md$/, '')
  const folderPath = parts.slice(0, -1).join(' / ')

  return (
    <div className="px-6 pt-4 pb-2 border-b border-[var(--border)] shrink-0">
      <h1 className="text-xl font-semibold truncate">{filename}</h1>
      {folderPath && (
        <p className="text-xs text-gray-400 mt-0.5 truncate">{folderPath}</p>
      )}
    </div>
  )
}
