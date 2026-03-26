'use client'

import { useEffect, useRef } from 'react'

interface Props {
  onClose: () => void
  onCopy: () => void
  onCloseTab: () => void
  onDelete: () => void
}

export default function NoteMenu({ onClose, onCopy, onCloseTab, onDelete }: Props) {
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

  return (
    <div
      ref={ref}
      className="absolute right-0 top-full mt-1 z-50 bg-[var(--bg)] border border-[var(--border)] rounded shadow-lg py-1 min-w-[160px] text-sm"
    >
      <button
        className="w-full text-left px-3 py-2 hover:bg-[var(--tab-hover)]"
        onClick={() => { onCloseTab(); onClose() }}
      >
        Close
      </button>
      <button
        className="w-full text-left px-3 py-2 hover:bg-[var(--tab-hover)]"
        onClick={() => { onCopy(); onClose() }}
      >
        Copy
      </button>
      <hr className="border-[var(--border)] my-1" />
      <button
        className="w-full text-left px-3 py-2 hover:bg-[var(--tab-hover)] text-red-500"
        onClick={() => { onDelete(); onClose() }}
      >
        Delete
      </button>
    </div>
  )
}
