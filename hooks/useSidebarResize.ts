import { useState, useRef, useCallback, useEffect } from 'react'

const STORAGE_KEYS = {
  tree: 'sidebarWidth',
  folder: 'sidebarWidthFolderView',
} as const

export type SidebarViewMode = keyof typeof STORAGE_KEYS

// The folder (column) view starts wide enough for one 300px column (useColumnResize's default).
const DEFAULT_WIDTHS: Record<SidebarViewMode, number> = { tree: 240, folder: 320 }

function loadWidth(mode: SidebarViewMode): number {
  if (typeof window === 'undefined') return DEFAULT_WIDTHS[mode]
  const saved = parseInt(localStorage.getItem(STORAGE_KEYS[mode]) ?? '', 10)
  return Number.isFinite(saved) ? saved : DEFAULT_WIDTHS[mode]
}

export function useSidebarResize(mode: SidebarViewMode) {
  const [sidebarWidth, setSidebarWidth] = useState(() => loadWidth(mode))
  const isResizing = useRef(false)
  const resizeStartX = useRef(0)
  const resizeStartWidth = useRef(sidebarWidth)
  const currentWidthRef = useRef(sidebarWidth)
  const modeRef = useRef(mode)

  useEffect(() => {
    modeRef.current = mode
    setSidebarWidth(loadWidth(mode))
  }, [mode])

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    isResizing.current = true
    resizeStartX.current = e.clientX
    resizeStartWidth.current = sidebarWidth

    const handleMouseMove = (ev: MouseEvent) => {
      if (!isResizing.current) return
      const delta = ev.clientX - resizeStartX.current
      const maxWidth = Math.min(900, Math.round(window.innerWidth * 0.7))
      const newWidth = Math.min(maxWidth, Math.max(160, resizeStartWidth.current + delta))
      currentWidthRef.current = newWidth
      setSidebarWidth(newWidth)
    }

    const handleMouseUp = () => {
      if (!isResizing.current) return
      isResizing.current = false
      localStorage.setItem(STORAGE_KEYS[modeRef.current], String(currentWidthRef.current))
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
  }, [sidebarWidth])

  return { sidebarWidth, handleResizeStart }
}
