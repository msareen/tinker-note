'use client'

import { useState, useEffect } from 'react'
import { getSyncMeta, type SyncMeta } from '@/lib/noteCache'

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

export function OfflineIndicator() {
  const [meta, setMeta] = useState<SyncMeta | null>(null)

  useEffect(() => {
    const read = async () => {
      const m = await getSyncMeta()
      setMeta(m ?? null)
    }
    read()
    const interval = setInterval(read, 5_000)
    return () => clearInterval(interval)
  }, [])

  if (!meta) return null

  if (meta.piOnline) {
    return (
      <span
        className="inline-block w-3 h-3 rounded-full bg-green-400 shrink-0 cursor-default select-none"
        title={`Synced ${formatRelTime(meta.manifestFetchedAt)}`}
      />
    )
  }

  if (!meta.manifestFetchedAt) {
    return (
      <span
        className="inline-block w-3 h-3 rounded-full bg-red-400 shrink-0 cursor-default select-none"
        title="No cache available"
      />
    )
  }

  return (
    <span
      className="inline-block w-3 h-3 rounded-full bg-yellow-400 shrink-0 cursor-default select-none"
      title={`Offline — cached ${formatRelTime(meta.manifestFetchedAt)}`}
    />
  )
}
