'use client'

import { useState, useEffect, useRef } from 'react'
import { RefreshCw } from 'lucide-react'
import { getSyncMeta, type SyncMeta } from '@/lib/noteCache'
import { Presence } from '@/lib/presence'

interface Props {
  onSyncNow?: () => Promise<void> | void
}

function formatRelTime(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts
  if (diff < 60) return 'just now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  const date = new Date(ts * 1000)
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function OfflineIndicator({ onSyncNow }: Props) {
  const [meta, setMeta] = useState<SyncMeta | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const read = async () => {
      const m = await getSyncMeta()
      setMeta(m ?? null)
    }
    read()
    const interval = setInterval(read, 5_000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  if (!meta) return null

  const dotClass = meta.piOnline
    ? 'bg-success'
    : meta.manifestFetchedAt
    ? 'bg-warning'
    : 'bg-danger'

  const summary = meta.piOnline
    ? `Synced ${formatRelTime(meta.manifestFetchedAt)}`
    : meta.manifestFetchedAt
    ? `Offline — cached ${formatRelTime(meta.manifestFetchedAt)}`
    : 'No cache available'

  const pending = meta.pendingMutations ?? 0

  const handleSyncNow = async () => {
    if (!onSyncNow || busy) return
    setBusy(true)
    try {
      await onSyncNow()
      const m = await getSyncMeta()
      setMeta(m ?? null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={wrapRef} className="relative inline-flex items-center">
      <button
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 cursor-pointer"
        title={summary}
      >
        <span className={`inline-block w-3 h-3 rounded-full shrink-0 ${dotClass}`} />
        {pending > 0 && (
          <span className="text-[10px] text-[var(--icon-muted)] tabular-nums">{pending}</span>
        )}
      </button>

      <Presence show={open}>{() => (
        <div className="anim-menu absolute top-5 right-0 z-[200] min-w-[240px] bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-xl p-3 text-sm">
          <div className="flex items-center gap-2 mb-2">
            <span className={`inline-block w-2.5 h-2.5 rounded-full ${dotClass}`} />
            <span className="font-medium text-[var(--fg)]">
              {meta.piOnline ? 'Online' : 'Offline'}
            </span>
          </div>
          <div className="text-xs text-[var(--icon-muted)] space-y-1">
            <div>{summary}</div>
            <div>Pending writes: <span className="tabular-nums">{pending}</span></div>
            {meta.lastError && (
              <div className="text-danger break-words">Error: {meta.lastError}</div>
            )}
          </div>
          {onSyncNow && (
            <button
              onClick={handleSyncNow}
              disabled={busy}
              className="mt-3 w-full inline-flex items-center justify-center gap-1.5 px-2 py-1 text-xs rounded-sm border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)] disabled:opacity-40"
            >
              <RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
              {busy ? 'Syncing…' : 'Sync now'}
            </button>
          )}
        </div>
      )}</Presence>
    </div>
  )
}
