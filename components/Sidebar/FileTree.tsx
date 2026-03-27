'use client'

import { useCallback, useState } from 'react'
import { RefreshCw } from 'lucide-react'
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

interface Props {
  tree: FileTreeNode[]
  loading: boolean
  error: string | null
  refresh: () => void
  onNewFile: (parentPath?: string) => void
  onNewFolder: (parentPath?: string) => void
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

  const mouseSensor = useSensor(MouseSensor, { activationConstraint: { distance: 5 } })
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 5 } })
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
    refresh()
  }

  if (loading) {
    return <div className="p-3 text-sm text-gray-400">Loading…</div>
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
    return <div className="p-3 text-sm text-gray-400">No notes yet.</div>
  }

  const activeLabel = activeId ? activeId.split('/').pop()?.replace(/\.md$/, '') : null

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]">
        <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">Files</span>
        <button
          className="p-1 rounded hover:bg-[var(--tab-hover)] text-gray-400 hover:text-[var(--fg)] text-base"
          onClick={refresh}
          title="Refresh file tree"
        >
          <RefreshCw size={15} />
        </button>
      </div>
      <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        <RootDroppable>
          {tree.map((node) => (
            <TreeNode
              key={node.path}
              node={node}
              onRefresh={refresh}
              onNewFile={handleNewFile}
              onNewFolder={handleNewFolder}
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
    </div>
  )
}
