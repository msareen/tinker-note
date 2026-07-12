'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Trash2, Undo2, X } from 'lucide-react'
import { useToast } from '@/store/toastStore'

export interface RecycleEntry {
  id: string
  fileName: string
  fileRecycleName: string
  fileLocation: string
  deletedAt: string
  size: number
}

interface Props {
  onClose: () => void
  refreshTree: (silent?: boolean) => Promise<void>
}

function formatRelative(iso: string): string {
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return ''
  const sec = Math.max(1, Math.floor((Date.now() - then) / 1000))
  if (sec < 60) return `${sec}s ago`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  const d = Math.floor(hr / 24)
  if (d < 30) return `${d}d ago`
  return new Date(iso).toLocaleDateString()
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export default function RecycleBinModal({ onClose, refreshTree }: Props) {
  const [entries, setEntries] = useState<RecycleEntry[] | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toast = useToast()

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/recycle', { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setEntries(Array.isArray(data.entries) ? data.entries : [])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load')
      setEntries([])
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const handleRestore = async (entry: RecycleEntry) => {
    setBusyId(entry.id)
    try {
      const res = await fetch('/api/recycle/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: entry.id, conflict: 'rename' }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
      toast.info(`Restored ${data.restoredPath ?? entry.fileName}`)
      await refreshTree(true)
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Restore failed')
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (entry: RecycleEntry) => {
    if (!window.confirm(`Permanently delete "${entry.fileName}"? This cannot be undone.`)) return
    setBusyId(entry.id)
    try {
      const res = await fetch(`/api/recycle?id=${encodeURIComponent(entry.id)}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error ?? `HTTP ${res.status}`)
      }
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Delete failed')
    } finally {
      setBusyId(null)
    }
  }

  const handleEmpty = async () => {
    if (!entries || entries.length === 0) return
    if (!window.confirm(`Permanently delete all ${entries.length} item(s) in the recycle bin? This cannot be undone.`)) return
    setBusyId('__all__')
    try {
      const res = await fetch('/api/recycle?all=1', { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error ?? `HTTP ${res.status}`)
      }
      toast.info('Recycle bin emptied')
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Empty failed')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px]" onClick={onClose}>
      <div
        className="bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-3xl mx-4 flex flex-col"
        style={{ maxHeight: '85vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
          <h2 className="text-base font-semibold text-[var(--fg)]">
            Recycle Bin{entries ? ` (${entries.length})` : ''}
          </h2>
          <div className="flex items-center gap-2">
            <button
              onClick={handleEmpty}
              disabled={!entries || entries.length === 0 || busyId === '__all__'}
              className="px-3 py-1 text-xs rounded border border-danger/40 text-danger hover:bg-danger/10 disabled:opacity-40"
            >
              {busyId === '__all__' ? 'Emptying…' : 'Empty Bin'}
            </button>
            <button
              onClick={onClose}
              className="p-1 rounded hover:bg-[var(--tab-hover)] text-[var(--icon)]"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {entries === null ? (
            <div className="flex items-center justify-center py-10 text-[var(--icon-muted)]">
              <Loader2 size={18} className="animate-spin" />
            </div>
          ) : error ? (
            <div className="text-danger text-sm">{error}</div>
          ) : entries.length === 0 ? (
            <div className="text-center py-10 text-[var(--icon-muted)] text-sm">
              Recycle bin is empty.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {entries.map((entry) => {
                const isBusy = busyId === entry.id
                return (
                  <div
                    key={entry.id}
                    className="border border-[var(--border)] rounded p-3 flex flex-col gap-2 bg-[var(--sidebar-bg)]"
                  >
                    <div className="text-sm font-semibold text-[var(--fg)] truncate" title={entry.fileName}>
                      {entry.fileName}
                    </div>
                    <div
                      className="text-xs text-[var(--icon-muted)] truncate"
                      title={entry.fileLocation || '/'}
                    >
                      {entry.fileLocation || '/'}
                    </div>
                    <div className="text-xs text-[var(--icon-muted)] flex justify-between">
                      <span>{formatRelative(entry.deletedAt)}</span>
                      <span>{formatSize(entry.size)}</span>
                    </div>
                    <div className="flex gap-2 pt-1">
                      <button
                        onClick={() => handleRestore(entry)}
                        disabled={isBusy}
                        className="flex-1 flex items-center justify-center gap-1 px-2 py-1 text-xs rounded border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)] disabled:opacity-40"
                      >
                        <Undo2 size={12} /> Restore
                      </button>
                      <button
                        onClick={() => handleDelete(entry)}
                        disabled={isBusy}
                        className="flex items-center justify-center gap-1 px-2 py-1 text-xs rounded border border-danger/40 text-danger hover:bg-danger/10 disabled:opacity-40"
                        title="Delete permanently"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
