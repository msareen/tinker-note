'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FileTreeNode, FileContent } from '@/types'
import { useToast } from '@/store/toastStore'
import { useEditorStore } from '@/store/editorStore'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import {
  offlineDeleteFile,
  offlineDeleteFolder,
  offlineRenameFile,
} from '@/lib/offlineMutations'

interface Props {
  node: FileTreeNode | null
  x: number
  y: number
  onClose: () => void
  onRefresh: (silent?: boolean) => void
  onNewFile?: (parentPath: string) => void
  onNewFolder?: (parentPath: string) => void
  isPinned?: boolean
  onTogglePin?: () => void
}

export default function ContextMenu({ node, x, y, onClose, onRefresh, onNewFile, onNewFolder, isPinned, onTogglePin }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const toast = useToast()
  const { activeTabPath, openTabs, closeTab, renameTab, selectedItems, setSelectedItems } = useEditorStore()
  const { publishedPaths, setPublished, setUnpublished } = useBlogStore()
  const { sharedPaths, setShared, setUnshared } = useShareStore()
  const isPublished = node?.type === 'file' && publishedPaths.has(node.path)
  const isShared = node?.type === 'file' && sharedPaths.has(node.path)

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

  const handleDownload = async () => {
    if (!node || node.type !== 'file') return
    try {
      const res = await fetch(`/api/files?path=${encodeURIComponent(node.path)}`)
      if (!res.ok) throw new Error('Failed to fetch file content')
      const data: FileContent = await res.json()
      
      const blob = new Blob([data.content], { type: 'text/markdown' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = node.name
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Download failed')
    }
    onClose()
  }

  const handleRename = async () => {
    if (!node) return
    const newName = prompt('New name:', node.name.replace(/\.md$/, ''))
    if (!newName || newName === node.name.replace(/\.md$/, '')) {
      onClose()
      return
    }
    const parentDir = node.path.includes('/') ? node.path.split('/').slice(0, -1).join('/') : ''
    const newPath = parentDir
      ? `${parentDir}/${newName}${node.type === 'file' ? '.md' : ''}`
      : `${newName}${node.type === 'file' ? '.md' : ''}`

    try {
      await offlineRenameFile(node.path, newPath)
      if (activeTabPath) {
        if (activeTabPath === node.path) {
          renameTab(node.path, newPath)
        } else if (node.type === 'folder' && activeTabPath.startsWith(node.path + '/')) {
          renameTab(activeTabPath, newPath + activeTabPath.slice(node.path.length))
        }
      }
      if (isPublished) {
        setUnpublished(node.path)
        setPublished(newPath)
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Rename failed')
    }
    onRefresh(true)
    onClose()
  }

  const handlePublish = async () => {
    if (!node || node.type !== 'file') return
    const res = await fetch('/api/blog/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: node.path }),
    })
    if (res.ok) {
      setPublished(node.path)
      toast.info('Published to blog')
    } else {
      toast.error('Failed to publish')
    }
    onClose()
  }

  const handleUnpublish = async () => {
    if (!node || node.type !== 'file') return
    const res = await fetch('/api/blog/unpublish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: node.path }),
    })
    if (res.ok) {
      setUnpublished(node.path)
      toast.info('Removed from blog')
    } else {
      toast.error('Failed to remove from blog')
    }
    onClose()
  }

  const handleShareLink = async () => {
    if (!node || node.type !== 'file') return
    const res = await fetch('/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: node.path, title: node.name.replace(/\.md$/, '') }),
    })
    if (res.ok) {
      const { token } = await res.json() as { token: string }
      setShared(node.path)
      const url = `${window.location.origin}/share/${token}`
      await navigator.clipboard.writeText(url)
      toast.info('Share link copied to clipboard')
    } else {
      toast.error('Failed to create share link')
    }
    onClose()
  }

  const handleUnshare = async () => {
    if (!node || node.type !== 'file') return
    const res = await fetch(`/api/share?path=${encodeURIComponent(node.path)}`, { method: 'DELETE' })
    if (res.ok) {
      setUnshared(node.path)
      toast.info('Share link revoked')
    } else {
      toast.error('Failed to revoke share link')
    }
    onClose()
  }

  const handleDelete = async () => {
    if (!node) return
    
    const isNodeSelected = selectedItems.some(i => i.path === node.path)
    const itemsToDelete = isNodeSelected ? selectedItems : [{ path: node.path, type: node.type }]
    
    const label = itemsToDelete.length > 1 
      ? `${itemsToDelete.length} items` 
      : node.type === 'file' ? `file "${node.name}"` : `folder "${node.name}"`
    
    const blogWarning = node.type === 'file' && publishedPaths.has(node.path)
      ? '\n\nA blog post exists for this file.'
      : ''
      
    if (!confirm(`Delete ${label}?${blogWarning}`)) {
      onClose()
      return
    }

    for (const item of itemsToDelete) {
      const isFolder = item.type === 'folder'
      try {
        if (isFolder) await offlineDeleteFolder(item.path)
        else await offlineDeleteFile(item.path)
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Unknown error'
        if (msg === 'Folder is not empty') {
          toast.error(`${item.path} Folder is not Empty`)
        } else {
          toast.error(`Failed to delete ${item.path}: ${msg}`)
        }
        continue
      }

      toast.info(`${item.path} deleted successfully`)

      // Cleanup tabs
      if (activeTabPath === item.path || (isFolder && activeTabPath?.startsWith(item.path + '/'))) {
        closeTab(activeTabPath!)
      }
      openTabs.forEach(tab => {
        if (tab.path === item.path || (isFolder && tab.path.startsWith(item.path + '/'))) {
          closeTab(tab.path)
        }
      })
    }

    setSelectedItems([])
    onRefresh(true)
    onClose()
  }

  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    if (!ref.current) return
    const rect = ref.current.getBoundingClientRect()
    const gutter = 8
    const maxTop = window.innerHeight - rect.height - gutter
    const maxLeft = window.innerWidth - rect.width - gutter
    // If the menu would clip at the bottom, flip it so its bottom edge sits at y
    const flippedTop = y - rect.height
    const top = y > maxTop
      ? Math.max(gutter, flippedTop >= gutter ? flippedTop : maxTop)
      : y
    const left = Math.max(gutter, Math.min(x, maxLeft))
    setPos({ top, left })
  }, [x, y, node])

  const menuStyle: React.CSSProperties = {
    position: 'fixed',
    top: pos?.top ?? y,
    left: pos?.left ?? x,
    visibility: pos ? 'visible' : 'hidden',
    zIndex: 1000,
  }

  return (
    <div
      ref={ref}
      style={menuStyle}
      className="bg-[var(--bg)] border border-[var(--border)] rounded shadow-lg py-1 min-w-[160px] text-sm"
    >
      {node === null ? (
        <>
          <button
            className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
            onClick={(e) => { e.stopPropagation(); onNewFile?.(''); onClose() }}
          >
            New File
          </button>
          <button
            className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
            onClick={(e) => { e.stopPropagation(); onNewFolder?.(''); onClose() }}
          >
            New Folder
          </button>
        </>
      ) : (
        <>
          {node.type === 'folder' && (
            <>
              <button
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); onNewFile?.(node.path); onClose() }}
              >
                New file here
              </button>
              <button
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); onNewFolder?.(node.path); onClose() }}
              >
                New folder here
              </button>
              <hr className="border-[var(--border)] my-1" />
            </>
          )}
          {onTogglePin && (
            <button
              className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
              onClick={(e) => { e.stopPropagation(); onTogglePin(); onClose() }}
            >
              {isPinned ? 'Unpin' : 'Pin to top'}
            </button>
          )}
          {node.type === 'file' && (
            <>
              <button
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); handleDownload() }}
              >
                Download
              </button>
              <hr className="border-[var(--border)] my-1" />
              <button
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); handleShareLink() }}
              >
                Share link
              </button>
              {isShared && (
                <button
                  className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
                  onClick={(e) => { e.stopPropagation(); handleUnshare() }}
                >
                  Unshare
                </button>
              )}
              <button
                className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); isPublished ? handleUnpublish() : handlePublish() }}
              >
                {isPublished ? 'Unpublish' : 'Publish'}
              </button>
              <hr className="border-[var(--border)] my-1" />
            </>
          )}
          <button
            className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]"
            onClick={(e) => { e.stopPropagation(); handleRename() }}
          >
            Rename
          </button>
          <button
            className="w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)] text-red-500"
            onClick={(e) => { e.stopPropagation(); handleDelete() }}
          >
            Delete
          </button>
        </>
      )}
    </div>
  )
}
