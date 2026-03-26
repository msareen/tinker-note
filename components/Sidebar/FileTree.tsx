'use client'

import { useCallback } from 'react'
import { useFileTree } from '@/hooks/useFileTree'
import TreeNode from './TreeNode'

interface Props {
  onNewFile: (parentPath?: string) => void
  onNewFolder: (parentPath?: string) => void
}

export default function FileTree({ onNewFile, onNewFolder }: Props) {
  const { tree, loading, error, refresh } = useFileTree()

  const handleNewFile = useCallback((parentPath: string) => {
    onNewFile(parentPath)
  }, [onNewFile])

  const handleNewFolder = useCallback((parentPath: string) => {
    onNewFolder(parentPath)
  }, [onNewFolder])

  if (loading) {
    return (
      <div className="p-3 text-sm text-gray-400">Loading…</div>
    )
  }

  if (error) {
    return (
      <div className="p-3 text-sm text-red-400">
        <p>Error: {error}</p>
        <button className="mt-1 underline" onClick={refresh}>Retry</button>
      </div>
    )
  }

  if (tree.length === 0) {
    return (
      <div className="p-3 text-sm text-gray-400">No notes yet.</div>
    )
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]">
        <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">Files</span>
        <button
          className="p-1 rounded hover:bg-[var(--tab-hover)] text-gray-400 hover:text-[var(--fg)] text-base"
          onClick={refresh}
          title="Refresh file tree"
        >
          ↻
        </button>
      </div>
      <div className="flex flex-col gap-0.5 px-1 py-1 flex-1 overflow-y-auto">
      {tree.map((node) => (
        <TreeNode
          key={node.path}
          node={node}
          onRefresh={refresh}
          onNewFile={handleNewFile}
          onNewFolder={handleNewFolder}
        />
      ))}
      </div>
    </div>
  )
}
