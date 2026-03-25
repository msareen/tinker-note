'use client'

import { useEffect, useRef } from 'react'
import type { FileTreeNode } from '@/types'

interface Props {
  node: FileTreeNode
  x: number
  y: number
  onClose: () => void
  onRefresh: () => void
  onNewFile?: (parentPath: string) => void
  onNewFolder?: (parentPath: string) => void
}

export default function ContextMenu({ node, x, y, onClose, onRefresh, onNewFile, onNewFolder }: Props) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [onClose])

  const handleRename = async () => {
    const newName = prompt('New name:', node.name.replace(/\.md$/, ''))
    if (!newName || newName === node.name.replace(/\.md$/, '')) {
      onClose()
      return
    }
    const parentDir = node.path.includes('/') ? node.path.split('/').slice(0, -1).join('/') : ''
    const newPath = parentDir
      ? `${parentDir}/${newName}${node.type === 'file' ? '.md' : ''}`
      : `${newName}${node.type === 'file' ? '.md' : ''}`

    const endpoint = node.type === 'file' ? '/api/files/rename' : '/api/files/rename'
    await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPath: node.path, newPath }),
    })
    onRefresh()
    onClose()
  }

  const handleDelete = async () => {
    const label = node.type === 'file' ? `file "${node.name}"` : `folder "${node.name}"`
    if (!confirm(`Delete ${label}?`)) {
      onClose()
      return
    }
    if (node.type === 'file') {
      await fetch(`/api/files?path=${encodeURIComponent(node.path)}`, { method: 'DELETE' })
    } else {
      await fetch(`/api/folders?path=${encodeURIComponent(node.path)}`, { method: 'DELETE' })
    }
    onRefresh()
    onClose()
  }

  const menuStyle: React.CSSProperties = {
    position: 'fixed',
    top: y,
    left: x,
    zIndex: 1000,
  }

  return (
    <div
      ref={ref}
      style={menuStyle}
      className="bg-[var(--bg)] border border-[var(--border)] rounded shadow-lg py-1 min-w-[160px] text-sm"
    >
      {node.type === 'folder' && (
        <>
          <button
            className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
            onClick={() => { onNewFile?.(node.path); onClose() }}
          >
            New file here
          </button>
          <button
            className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
            onClick={() => { onNewFolder?.(node.path); onClose() }}
          >
            New folder here
          </button>
          <hr className="border-[var(--border)] my-1" />
        </>
      )}
      <button
        className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
        onClick={handleRename}
      >
        Rename
      </button>
      <button
        className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)] text-red-500"
        onClick={handleDelete}
      >
        Delete
      </button>
    </div>
  )
}
