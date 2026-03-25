'use client'

import { useCallback } from 'react'
import { useFileTree } from '@/hooks/useFileTree'
import TreeNode from './TreeNode'
import { useEditorStore } from '@/store/editorStore'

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
    <div className="flex flex-col gap-0.5 px-1">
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
  )
}
