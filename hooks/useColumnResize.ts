import { useState, useRef, useCallback } from 'react'

const DEFAULT_WIDTH = 300
const MIN_WIDTH = 200
const MAX_WIDTH = 700
const STORAGE_KEY = 'explorerColumnWidths'

function loadWidths(): Record<number, number> {
  if (typeof window === 'undefined') return {}
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
  } catch {
    return {}
  }
}

export function useColumnResize() {
  const [widths, setWidths] = useState<Record<number, number>>(loadWidths)
  const isResizing = useRef(false)
  const resizingIndex = useRef(0)
  const resizeStartX = useRef(0)
  const resizeStartWidth = useRef(DEFAULT_WIDTH)
  const currentWidthRef = useRef(DEFAULT_WIDTH)

  const getColumnWidth = useCallback((index: number) => widths[index] ?? DEFAULT_WIDTH, [widths])

  const handleResizeStart = useCallback((index: number) => (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    isResizing.current = true
    resizingIndex.current = index
    resizeStartX.current = e.clientX
    resizeStartWidth.current = widths[index] ?? DEFAULT_WIDTH

    const handleMouseMove = (ev: MouseEvent) => {
      if (!isResizing.current) return
      const delta = ev.clientX - resizeStartX.current
      const newWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, resizeStartWidth.current + delta))
      currentWidthRef.current = newWidth
      setWidths((prev) => ({ ...prev, [resizingIndex.current]: newWidth }))
    }

    const handleMouseUp = () => {
      if (!isResizing.current) return
      isResizing.current = false
      setWidths((prev) => {
        const next = { ...prev, [resizingIndex.current]: currentWidthRef.current }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
        return next
      })
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
  }, [widths])

  return { getColumnWidth, handleResizeStart }
}
