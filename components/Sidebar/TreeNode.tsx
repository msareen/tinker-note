'use client'

import { useState, useCallback, useRef } from 'react'
import { CSS } from '@dnd-kit/utilities'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { ChevronRight, ChevronDown, Folder, FolderOpen, FileText, Pin } from 'lucide-react'
import type { FileTreeNode } from '@/types'
import { useEditorStore } from '@/store/editorStore'
import ContextMenu from './ContextMenu'

interface Props {
  node: FileTreeNode
  onRefresh: () => void
  onNewFile: (parentPath: string) => void
  onNewFolder: (parentPath: string) => void
  depth?: number
  isPinned?: boolean
  onTogglePin?: (path: string) => void
}

export default function TreeNode({ node, onRefresh, onNewFile, onNewFolder, depth = 0, isPinned, onTogglePin }: Props) {
  const { openFile, openTabs, activeTabPath, setLoadingFile } = useEditorStore()
  const [expanded, setExpanded] = useState(() => {
    if (typeof window === 'undefined') return true
    return localStorage.getItem(`folder-expanded:${node.path}`) !== 'false'
  })
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)

  // Long-press for mobile context menu
  const longPressTimer = useRef<ReturnType<typeof setTimeout>>()
  const touchOrigin = useRef<{ x: number; y: number } | null>(null)
  const longPressActivated = useRef(false)
  const lastTouchTime = useRef(0)

  const isActive = activeTabPath === node.path
  const tab = openTabs.find((t) => t.path === node.path)
  const isDirty = tab?.isDirty ?? false

  const { attributes, listeners, setNodeRef: setDragRef, transform, isDragging } = useDraggable({
    id: node.path,
  })
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: node.path,
    disabled: node.type !== 'folder',
  })

  const setRef = (el: HTMLDivElement | null) => {
    setDragRef(el)
    if (node.type === 'folder') setDropRef(el)
  }

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ x: e.clientX, y: e.clientY })
  }, [])

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    longPressActivated.current = false
    touchOrigin.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
    longPressTimer.current = setTimeout(() => {
      if (touchOrigin.current) {
        setContextMenu({ x: touchOrigin.current.x, y: touchOrigin.current.y })
        touchOrigin.current = null
        longPressActivated.current = true
      }
    }, 500)
  }, [])

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (!touchOrigin.current) return
    const dx = Math.abs(e.touches[0].clientX - touchOrigin.current.x)
    const dy = Math.abs(e.touches[0].clientY - touchOrigin.current.y)
    if (dx > 10 || dy > 10) {
      clearTimeout(longPressTimer.current)
      touchOrigin.current = null
    }
  }, [])

  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    clearTimeout(longPressTimer.current)
    if (longPressActivated.current) {
      e.preventDefault()
      e.stopPropagation()
      // Use a small timeout to reset so that onClick can check it
      setTimeout(() => {
        longPressActivated.current = false
      }, 100)
    }
    touchOrigin.current = null
    lastTouchTime.current = Date.now()
  }, [])

  const toggleExpand = (e: React.MouseEvent) => {
    if (longPressActivated.current) return
    // Prevent double trigger on mobile if click fires right after touchend
    if (Date.now() - lastTouchTime.current < 100) return

    const next = !expanded
    setExpanded(next)
    localStorage.setItem(`folder-expanded:${node.path}`, String(next))
  }

  const handleFileClick = async (e: React.MouseEvent) => {
    if (longPressActivated.current) return
    if (Date.now() - lastTouchTime.current < 100) return

    const state = useEditorStore.getState()
    const currentTab = state.openTabs.find((t) => t.path === state.activeTabPath)
    if (currentTab?.isDirty && !confirm('Unsaved changes. Open anyway?')) return
    setLoadingFile(true)
    try {
      const res = await fetch(`/api/files?path=${encodeURIComponent(node.path)}`)
      const data = await res.json()
      openFile(node.path, data.content ?? '')
    } catch {
      setLoadingFile(false)
    }
    if (window.innerWidth < 1024) {
      state.setSidebarOpen(false)
    }
  }

  const indent = depth * 16

  // Merge dnd-kit listeners with our touch handlers
  const mergedListeners = {
    ...listeners,
    onTouchStart: (e: React.TouchEvent<Element>) => {
      listeners?.onTouchStart?.(e as React.TouchEvent<Element> & React.TouchEvent)
      handleTouchStart(e as React.TouchEvent<Element> & React.TouchEvent)
    },
    onTouchMove: (e: React.TouchEvent<Element>) => {
      listeners?.onTouchMove?.(e as React.TouchEvent<Element> & React.TouchEvent)
      handleTouchMove(e as React.TouchEvent<Element> & React.TouchEvent)
    },
    onTouchEnd: (e: React.TouchEvent<Element>) => {
      listeners?.onTouchEnd?.(e as React.TouchEvent<Element> & React.TouchEvent)
      handleTouchEnd(e as React.TouchEvent<Element> & React.TouchEvent)
    },
  }

  if (node.type === 'folder') {
    return (
      <div>
        <div
          ref={setRef}
          className={`flex items-center gap-1.5 px-2 py-1.5 cursor-pointer hover:bg-[var(--tab-hover)] select-none rounded ${
            isOver && !isDragging ? 'ring-1 ring-blue-400 bg-blue-400/10' : ''
          }`}
          style={{
            paddingLeft: `${indent + 8}px`,
            transform: CSS.Translate.toString(transform),
            opacity: isDragging ? 0.4 : 1,
          }}
          onClick={toggleExpand}
          onContextMenu={handleContextMenu}
          {...mergedListeners}
          {...attributes}
        >
          <span className="text-gray-400 shrink-0">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
          <span className="text-yellow-500 shrink-0">
            {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
          </span>
          <span className="text-sm truncate flex-1">{node.name}</span>
          {isPinned && <span className="text-[var(--accent)] shrink-0"><Pin size={12} /></span>}
        </div>

        {expanded && node.children && (
          <div>
            {node.children.map((child) => (
              <TreeNode
                key={child.path}
                node={child}
                onRefresh={onRefresh}
                onNewFile={onNewFile}
                onNewFolder={onNewFolder}
                depth={depth + 1}
                onTogglePin={onTogglePin}
              />
            ))}
          </div>
        )}

        {contextMenu && (
          <ContextMenu
            node={node}
            x={contextMenu.x}
            y={contextMenu.y}
            onClose={() => setContextMenu(null)}
            onRefresh={onRefresh}
            onNewFile={onNewFile}
            onNewFolder={onNewFolder}
            isPinned={isPinned}
            onTogglePin={onTogglePin ? () => onTogglePin(node.path) : undefined}
          />
        )}
      </div>
    )
  }

  return (
    <div
      ref={setDragRef}
      className={`flex items-center gap-1.5 px-2 py-1.5 cursor-pointer hover:bg-[var(--tab-hover)] select-none rounded ${
        isActive ? 'bg-[var(--tab-active)] font-medium' : ''
      }`}
      style={{
        paddingLeft: `${indent + 20}px`,
        transform: CSS.Translate.toString(transform),
        opacity: isDragging ? 0.4 : 1,
      }}
      onClick={handleFileClick}
      onContextMenu={handleContextMenu}
      {...mergedListeners}
      {...attributes}
    >
      <span className="text-gray-400 shrink-0">
        <FileText size={16} />
      </span>
      <span className="text-sm truncate flex-1">
        {node.name.replace(/\.md$/, '')}
      </span>
      {isPinned && <span className="text-[var(--accent)] shrink-0"><Pin size={12} /></span>}
      {isDirty && <span className="text-blue-400 text-xs shrink-0">●</span>}

      {contextMenu && (
        <ContextMenu
          node={node}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onRefresh={onRefresh}
          onNewFile={onNewFile}
          onNewFolder={onNewFolder}
          isPinned={isPinned}
          onTogglePin={onTogglePin ? () => onTogglePin(node.path) : undefined}
        />
      )}
    </div>
  )
}
