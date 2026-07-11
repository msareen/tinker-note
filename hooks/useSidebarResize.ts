import { useState, useRef, useCallback } from 'react'

export function useSidebarResize() {
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === 'undefined') return 240
    return parseInt(localStorage.getItem('sidebarWidth') ?? '240', 10)
  })
  const isResizing = useRef(false)
  const resizeStartX = useRef(0)
  const resizeStartWidth = useRef(sidebarWidth)
  const currentWidthRef = useRef(sidebarWidth)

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
      localStorage.setItem('sidebarWidth', String(currentWidthRef.current))
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
  }, [sidebarWidth])

  return { sidebarWidth, handleResizeStart }
}
