'use client'

import { useCallback, useState, useEffect } from 'react'
import { RefreshCw, FilePlus, FolderPlus } from 'lucide-react'
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  useDroppable,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type { FileTreeNode } from '@/types'
import { useEditorStore } from '@/store/editorStore'
import TreeNode from './TreeNode'
import ContextMenu from './ContextMenu'

interface Props {
  tree: FileTreeNode[]
  loading: boolean
  error: string | null
  refresh: (silent?: boolean) => void
  onNewFile: (parentPath?: string) => void
  onNewFolder: (parentPath?: string) => void
}

function flattenTree(nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes.flatMap((n) => [n, ...(n.children ? flattenTree(n.children) : [])])
}

function RootDroppable({ children }: { children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: '__root__' })
  return (
    <div
      ref={setNodeRef}
      className={`flex flex-col gap-0.5 px-1 py-1 flex-1 overflow-y-auto ${isOver ? 'bg-blue-400/5' : ''}`}
    >
      {children}
    </div>
  )
}

export default function FileTree({ tree, loading, error, refresh, onNewFile, onNewFolder }: Props) {
  const { renameTab } = useEditorStore()
  const [activeId, setActiveId] = useState<string | null>(null)
  const [pinnedPaths, setPinnedPaths] = useState<string[]>([])
  const [rootMenu, setRootMenu] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    try {
      const stored = localStorage.getItem('pinned-paths')
      if (stored) setPinnedPaths(JSON.parse(stored))
    } catch {
      // ignore
    }
  }, [])

  const togglePin = useCallback((path: string) => {
    setPinnedPaths((prev) => {
      const next = prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]
      localStorage.setItem('pinned-paths', JSON.stringify(next))
      return next
    })
  }, [])

  // Longer drag delay on touch (600ms) so 500ms long-press opens context menu first
  const mouseSensor = useSensor(MouseSensor, { activationConstraint: { distance: 5 } })
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: 600, tolerance: 5 } })
  const sensors = useSensors(mouseSensor, touchSensor)

  const handleNewFile = useCallback((parentPath: string) => {
    onNewFile(parentPath)
  }, [onNewFile])

  const handleNewFolder = useCallback((parentPath: string) => {
    onNewFolder(parentPath)
  }, [onNewFolder])

  const handleDragStart = ({ active }: DragStartEvent) => {
    setActiveId(active.id as string)
  }

  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    setActiveId(null)
    if (!over) return
    const src = active.id as string
    const targetDir = over.id === '__root__' ? '' : over.id as string
    const filename = src.split('/').pop()!
    const srcParent = src.includes('/') ? src.split('/').slice(0, -1).join('/') : ''
    if (srcParent === targetDir) return
    if (src === over.id) return
    if (targetDir.startsWith(src + '/')) return
    const newPath = targetDir ? `${targetDir}/${filename}` : filename
    await fetch('/api/files/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPath: src, newPath }),
    })
    renameTab(src, newPath)
    refresh(true)
  }

  if (loading) {
    return <div className="p-3 text-sm text-[var(--icon-muted)]">Loading…</div>
  }

  if (error) {
    return (
      <div className="p-3 text-sm text-red-400">
        <p>Error: {error}</p>
        <button className="mt-1 underline" onClick={() => refresh()}>Retry</button>
      </div>
    )
  }

  if (tree.length === 0) {
    return (
      <div
        className="flex flex-col h-full"
        onContextMenu={(e) => {
          e.preventDefault()
          setRootMenu({ x: e.clientX, y: e.clientY })
        }}
      >
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]">
          <span className="text-xs font-semibold text-[var(--icon-muted)]">Files</span>
          <button
            className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)] text-[var(--icon)] hover:text-[var(--fg)] text-xs"
            onClick={() => refresh()}
            title="Refresh file tree"
          >
            <RefreshCw size={13} />
            Refresh
          </button>
        </div>
        <div className="border-b border-[var(--border)]">
          <button
            className="flex items-center gap-2 w-full px-3 py-1.5 text-sm font-semibold text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]"
            onClick={() => onNewFile()}
          >
            <FilePlus size={14} />
            New File
          </button>
          <button
            className="flex items-center gap-2 w-full px-3 py-1.5 text-sm font-semibold text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]"
            onClick={() => onNewFolder()}
          >
            <FolderPlus size={14} />
            New Folder
          </button>
        </div>
        <div className="flex-1 p-3 text-sm text-[var(--icon-muted)]">No notes yet.</div>
        {rootMenu && (
          <ContextMenu
            node={null}
            x={rootMenu.x}
            y={rootMenu.y}
            onClose={() => setRootMenu(null)}
            onRefresh={refresh}
            onNewFile={(p) => onNewFile(p || undefined)}
            onNewFolder={(p) => onNewFolder(p || undefined)}
          />
        )}
      </div>
    )
  }

  const activeLabel = activeId ? activeId.split('/').pop()?.replace(/\.md$/, '') : null
  const allNodes = flattenTree(tree)
  const pinnedNodes = pinnedPaths
    .map((path) => allNodes.find((n) => n.path === path))
    .filter((n): n is FileTreeNode => !!n)

  return (
    <div
      className="flex flex-col h-full"
      onContextMenu={(e) => {
        // Only open root menu when clicking on the empty tree area (not on a node)
        if ((e.target as HTMLElement).closest('[data-tree-node]')) return
        e.preventDefault()
        setRootMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]">
        <span className="text-xs font-semibold text-[var(--icon-muted)]">Files</span>
        <button
          className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)] text-[var(--icon)] hover:text-[var(--fg)] text-xs"
          onClick={() => refresh()}
          title="Refresh file tree"
        >
          <RefreshCw size={13} />
          Refresh
        </button>
      </div>
      <div className="border-b border-[var(--border)]">
        <button
          className="flex items-center gap-2 w-full px-3 py-1.5 text-sm font-semibold text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]"
          onClick={() => onNewFile()}
        >
          <FilePlus size={14} />
          New File
        </button>
        <button
          className="flex items-center gap-2 w-full px-3 py-1.5 text-sm font-semibold text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]"
          onClick={() => onNewFolder()}
        >
          <FolderPlus size={14} />
          New Folder
        </button>
      </div>
      <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        <RootDroppable>
          {pinnedNodes.length > 0 && (
            <>
              <div className="px-2 pt-1 pb-0.5">
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)] opacity-70">Pinned</span>
              </div>
              {pinnedNodes.map((node) => (
                <TreeNode
                  key={`pinned:${node.path}`}
                  node={node}
                  onRefresh={refresh}
                  onNewFile={handleNewFile}
                  onNewFolder={handleNewFolder}
                  depth={0}
                  isPinned
                  onTogglePin={togglePin}
                />
              ))}
              <hr className="border-[var(--border)] mx-2 my-1" />
            </>
          )}
          {tree.map((node) => (
            <TreeNode
              key={node.path}
              node={node}
              onRefresh={refresh}
              onNewFile={handleNewFile}
              onNewFolder={handleNewFolder}
              onTogglePin={togglePin}
              isPinned={pinnedPaths.includes(node.path)}
            />
          ))}
        </RootDroppable>
        <DragOverlay>
          {activeLabel ? (
            <span className="px-2 py-1 bg-[var(--bg)] border border-[var(--border)] rounded text-sm shadow-lg opacity-90">
              {activeLabel}
            </span>
          ) : null}
        </DragOverlay>
      </DndContext>
      {rootMenu && (
        <ContextMenu
          node={null}
          x={rootMenu.x}
          y={rootMenu.y}
          onClose={() => setRootMenu(null)}
          onRefresh={refresh}
          onNewFile={(p) => onNewFile(p || undefined)}
          onNewFolder={(p) => onNewFolder(p || undefined)}
        />
      )}
    </div>
  )
}
