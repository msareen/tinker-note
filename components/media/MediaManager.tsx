'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import { useMediaStore } from '@/store/mediaStore'
import { useMediaUpload } from '@/hooks/useMediaUpload'
import MediaCard from './MediaCard'

interface Props {
  onBack: () => void
}

export default function MediaManager({ onBack }: Props) {
  const { entries, loading, error, fetch: fetchMedia } = useMediaStore()
  const { uploadFiles } = useMediaUpload()
  const [search, setSearch] = useState('')
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    fetchMedia()
  }, [fetchMedia])

  const filtered = entries.filter((e) =>
    e.name.toLowerCase().includes(search.toLowerCase())
  )

  const handleFileSelect = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? [])
      if (!files.length) return
      setUploading(true)
      await uploadFiles(files)
      await fetchMedia()
      setUploading(false)
      // Reset input so the same file can be re-selected
      if (fileInputRef.current) fileInputRef.current.value = ''
    },
    [uploadFiles, fetchMedia]
  )

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--border)]">
        <button
          onClick={onBack}
          className="text-xs text-[var(--icon-muted)] hover:text-[var(--fg)] transition-colors"
          title="Back to settings"
        >
          ← Back
        </button>
        <span className="flex-1 text-sm font-semibold text-[var(--fg)]">Media</span>
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
          className="text-xs px-3 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 transition-opacity"
        >
          {uploading ? 'Uploading…' : 'Upload'}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,audio/*,video/*,.heic,.heif"
          multiple
          className="hidden"
          onChange={handleFileSelect}
        />
      </div>

      {/* Search */}
      <div className="px-4 py-2 border-b border-[var(--border)]">
        <input
          type="search"
          placeholder="Search media…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full text-xs px-2 py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)] placeholder-[var(--icon-muted)] outline-hidden focus:border-[var(--accent)]"
        />
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        {loading && (
          <p className="text-xs text-[var(--icon-muted)] text-center py-8">Loading…</p>
        )}
        {error && !loading && (
          <p className="text-xs text-danger text-center py-8">{error}</p>
        )}
        {!loading && !error && filtered.length === 0 && (
          <p className="text-xs text-[var(--icon-muted)] text-center py-8">
            {search ? 'No results' : 'No media yet. Drop images onto the editor to upload.'}
          </p>
        )}
        {!loading && !error && filtered.length > 0 && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {filtered.map((entry) => (
              <MediaCard key={entry.id} entry={entry} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
