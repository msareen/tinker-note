'use client'

import { useState, useRef, useEffect } from 'react'

interface Props {
  onConfirm: (name: string) => void
  onCancel: () => void
}

export function NewFolderDialog({ onConfirm, onCancel }: Props) {
  const [name, setName] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const submit = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    onConfirm(trimmed)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') submit()
    if (e.key === 'Escape') onCancel()
  }

  const handleBackdrop = (e: React.MouseEvent) => {
    if (e.target === backdropRef.current) onCancel()
  }

  return (
    <div
      ref={backdropRef}
      className="anim-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={handleBackdrop}
    >
      <div className="anim-pop bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-sm mx-4 p-5 text-sm">
        <h2 className="font-semibold text-base mb-4">New Folder</h2>

        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Folder name"
          className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm px-2 py-1.5 text-[var(--fg)] focus:outline-hidden focus:border-[var(--accent)]"
        />

        <div className="flex justify-end gap-2 pt-4">
          <button
            onClick={onCancel}
            className="px-3 py-1.5 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] text-[var(--fg)]"
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={!name.trim()}
            className="px-3 py-1.5 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50"
          >
            Create
          </button>
        </div>
      </div>
    </div>
  )
}
