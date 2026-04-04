'use client'

import { useState, useCallback } from 'react'
import { useEditorStore } from '@/store/editorStore'
import { useBlogStore } from '@/store/blogStore'
import NoteMenu from './NoteMenu'
import type { ViewMode } from '@/types'

interface Props {
  onTreeRefresh: (silent?: boolean) => void
}

export default function Breadcrumb({ onTreeRefresh }: Props) {
  const { activeTabPath, openTabs, closeTab, viewMode, setViewMode } = useEditorStore()
  const { publishedPaths, setPublished, setUnpublished } = useBlogStore()
  const [menuOpen, setMenuOpen] = useState(false)

  const activeTab = activeTabPath ? openTabs.find((t) => t.path === activeTabPath) : undefined
  const parts = activeTabPath ? activeTabPath.split('/') : []
  const filename = parts.length ? parts[parts.length - 1].replace(/\.md$/, '') : ''
  const folderPath = parts.slice(0, -1).join(' / ')

  const handleCopy = useCallback(() => {
    if (activeTab?.content) {
      navigator.clipboard.writeText(activeTab.content)
    }
  }, [activeTab])

  const handleDownload = useCallback(() => {
    if (activeTab?.content && activeTabPath) {
      const parts = activeTabPath.split('/')
      const name = parts[parts.length - 1]
      const blob = new Blob([activeTab.content], { type: 'text/markdown' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    }
  }, [activeTab, activeTabPath])

  const handlePublish = useCallback(async () => {
    if (!activeTabPath) return
    const res = await fetch('/api/blog/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: activeTabPath }),
    })
    if (res.ok) setPublished(activeTabPath)
  }, [activeTabPath, setPublished])

  const handleUnpublish = useCallback(async () => {
    if (!activeTabPath) return
    const res = await fetch('/api/blog/unpublish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: activeTabPath }),
    })
    if (res.ok) setUnpublished(activeTabPath)
  }, [activeTabPath, setUnpublished])

  const handleDelete = useCallback(async () => {
    if (!activeTabPath) return
    const blogWarning = publishedPaths.has(activeTabPath) ? '\n\nA blog post exists for this file.' : ''
    if (!confirm(`Delete "${filename}"?${blogWarning}`)) return
    await fetch(`/api/files?path=${encodeURIComponent(activeTabPath)}`, { method: 'DELETE' })
    closeTab(activeTabPath)
    onTreeRefresh(true)
  }, [activeTabPath, filename, closeTab, onTreeRefresh])

  if (!activeTabPath) return null

  return (
    <div className="relative flex items-start justify-between px-6 pt-4 pb-2 border-b border-[var(--border)] shrink-0">
      <div className="flex-1 min-w-0 mr-2">
        <h1 className="text-xl font-semibold truncate">
          {filename}
          {publishedPaths.has(activeTabPath) && (
            <span className="text-[var(--accent)] font-normal italic text-sm"> (published)</span>
          )}
        </h1>
        {folderPath && (
          <p className="text-xs text-gray-400 mt-0.5 truncate">{folderPath}</p>
        )}
      </div>
      <div className="relative shrink-0 mt-1">
        <button
          className="p-1 rounded hover:bg-[var(--tab-hover)] text-gray-400 hover:text-[var(--fg)] text-lg leading-none"
          onClick={() => setMenuOpen((o) => !o)}
          title="Note actions"
        >
          ⋯
        </button>
        {menuOpen && (
          <NoteMenu
            onClose={() => setMenuOpen(false)}
            onCopy={handleCopy}
            onDownload={handleDownload}
            onCloseTab={() => closeTab(activeTabPath)}
            onDelete={handleDelete}
            viewMode={viewMode}
            onSetViewMode={(m: ViewMode) => { setViewMode(m); localStorage.setItem('viewMode', m) }}
            isPublished={publishedPaths.has(activeTabPath)}
            onPublish={handlePublish}
            onUnpublish={handleUnpublish}
          />
        )}
      </div>
    </div>
  )
}
