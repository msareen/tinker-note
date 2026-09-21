'use client'

import { useState, useRef, useCallback } from 'react'
import type { MediaEntry } from '@/types/api'
import { useMediaStore } from '@/store/mediaStore'
import { useToast } from '@/store/toastStore'
import { buildMarkdownRef } from '@/hooks/useMediaUpload'
import { useMediaSrc } from '@/lib/crypto/mediaBlobCache'

interface Props {
  entry: MediaEntry
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export default function MediaCard({ entry }: Props) {
  const { fetch: refetch } = useMediaStore()
  const toast = useToast()
  const [editingName, setEditingName] = useState(false)
  const [nameValue, setNameValue] = useState(entry.name)
  const [deleting, setDeleting] = useState(false)
  const [imgError, setImgError] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const isImage = entry.type.startsWith('image/')
  const isAudio = entry.type.startsWith('audio/')
  const isVideo = entry.type.startsWith('video/')

  // Resolves to a decrypted blob: URL for an encrypted attachment, or the
  // plain URL unchanged otherwise — see lib/crypto/mediaBlobCache.ts.
  const thumbnailSrc = useMediaSrc(`/api/media?path=${encodeURIComponent(entry.filename)}`)

  const handleNameClick = useCallback(() => {
    setEditingName(true)
    setTimeout(() => inputRef.current?.select(), 0)
  }, [])

  const commitRename = useCallback(async () => {
    setEditingName(false)
    const trimmed = nameValue.trim()
    if (!trimmed || trimmed === entry.name) {
      setNameValue(entry.name)
      return
    }
    try {
      const res = await fetch('/api/media', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: entry.id, newName: trimmed }),
      })
      if (!res.ok) {
        toast.error('Failed to rename media')
        setNameValue(entry.name)
        return
      }
      await refetch()
    } catch {
      toast.error('Failed to rename media')
      setNameValue(entry.name)
    }
  }, [nameValue, entry.name, entry.id, refetch, toast])

  const handleDelete = useCallback(async () => {
    if (!confirm(`Delete "${entry.name}"? This cannot be undone.`)) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/media?path=${encodeURIComponent(entry.filename)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        toast.error('Failed to delete media')
        setDeleting(false)
        return
      }
      await refetch()
    } catch {
      toast.error('Failed to delete media')
      setDeleting(false)
    }
  }, [entry.filename, entry.name, refetch, toast])

  const handleCopyLink = useCallback(() => {
    const ref = buildMarkdownRef(entry)
    navigator.clipboard.writeText(ref).then(
      () => toast.info('Markdown link copied'),
      () => toast.error('Failed to copy to clipboard')
    )
  }, [entry, toast])

  return (
    <div className="flex flex-col rounded-lg border border-[var(--border)] overflow-hidden bg-[var(--sidebar-bg)] hover:border-[var(--accent)] transition-colors">
      {/* Thumbnail */}
      <div className="h-24 flex items-center justify-center bg-[var(--bg)] text-[var(--icon-muted)]">
        {isImage && !imgError && thumbnailSrc ? (
          <img
            src={thumbnailSrc}
            alt={entry.name}
            className="h-full w-full object-cover"
            loading="lazy"
            onError={() => setImgError(true)}
          />
        ) : isAudio ? (
          <span className="text-3xl">🎵</span>
        ) : isVideo ? (
          <span className="text-3xl">🎬</span>
        ) : (
          <span className="text-3xl">📎</span>
        )}
      </div>

      {/* Info */}
      <div className="flex flex-col gap-1 p-2 flex-1">
        {editingName ? (
          <input
            ref={inputRef}
            value={nameValue}
            onChange={(e) => setNameValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') { setEditingName(false); setNameValue(entry.name) }
            }}
            className="text-xs font-medium text-[var(--fg)] bg-[var(--bg)] border border-[var(--accent)] rounded px-1 w-full outline-none"
            autoFocus
          />
        ) : (
          <button
            onClick={handleNameClick}
            className="text-xs font-medium text-[var(--fg)] hover:text-[var(--accent)] text-left truncate w-full"
            title={`${entry.name} — click to rename`}
          >
            {entry.name}
          </button>
        )}

        <p className="text-[10px] text-[var(--icon-muted)] truncate">
          {formatBytes(entry.size)} · {formatDate(entry.uploadedAt)}
        </p>
      </div>

      {/* Actions */}
      <div className="flex border-t border-[var(--border)]">
        <button
          onClick={handleCopyLink}
          title="Copy markdown link"
          className="flex-1 text-[10px] py-1.5 text-[var(--icon-muted)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
        >
          Copy link
        </button>
        <div className="w-px bg-[var(--border)]" />
        <button
          onClick={handleDelete}
          disabled={deleting}
          title="Delete media"
          className="flex-1 text-[10px] py-1.5 text-danger hover:text-danger hover:bg-[var(--tab-hover)] transition-colors disabled:opacity-50"
        >
          {deleting ? '…' : 'Delete'}
        </button>
      </div>
    </div>
  )
}
