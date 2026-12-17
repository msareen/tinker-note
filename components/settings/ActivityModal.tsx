'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import {
  X, History, Loader2, FilePlus2, FilePen, Trash2, ArrowRight,
  Copy, Undo2, FolderPlus, FolderMinus, ImagePlus, ImageOff, Globe, Terminal, Laptop, KeyRound, ShieldCheck,
} from 'lucide-react'

interface Props {
  onClose: () => void
}

type AuditVia = 'session' | 'api-key' | 'local'

interface AuditEntry {
  ts: string
  action: string
  path: string
  toPath?: string
  via: AuditVia
  keyId?: string
  keyLabel?: string
  count?: number
  firstTs?: string
}

/** Icon + human label per action. Unknown actions fall back to a generic pen. */
const ACTIONS: Record<string, { icon: typeof FilePen; label: string; tone?: string }> = {
  create: { icon: FilePlus2, label: 'Created' },
  update: { icon: FilePen, label: 'Edited' },
  delete: { icon: Trash2, label: 'Deleted', tone: 'text-danger' },
  rename: { icon: ArrowRight, label: 'Renamed' },
  copy: { icon: Copy, label: 'Copied' },
  restore: { icon: Undo2, label: 'Restored' },
  'folder-create': { icon: FolderPlus, label: 'New folder' },
  'folder-delete': { icon: FolderMinus, label: 'Deleted folder', tone: 'text-danger' },
  'media-upload': { icon: ImagePlus, label: 'Uploaded' },
  'media-delete': { icon: ImageOff, label: 'Deleted media', tone: 'text-danger' },
  'plugin-data-write': { icon: FilePen, label: 'Plugin saved data' },
  'plugin-data-delete': { icon: Trash2, label: 'Plugin data removed', tone: 'text-danger' },
  'vault-unlock': { icon: KeyRound, label: 'Server unlocked vault' },
  'vault-access-change': { icon: ShieldCheck, label: 'Vault protection changed' },
  'password-reset': { icon: KeyRound, label: 'Password reset', tone: 'text-danger' },
  'rejected-path': { icon: ShieldCheck, label: 'Refused a protected path', tone: 'text-danger' },
}

const VIA: Record<AuditVia, { icon: typeof Globe; label: string }> = {
  session: { icon: Globe, label: 'Web' },
  'api-key': { icon: Terminal, label: 'API key' },
  local: { icon: Laptop, label: 'Local' },
}

/** Relative time for recent entries, absolute once past a week. */
function fmtWhen(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return iso
  const mins = Math.floor((Date.now() - t) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${days}d ago`
  return new Date(t).toLocaleDateString()
}

/** Groups entries under Today / Yesterday / a date heading. */
function dayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const isSameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
  if (isSameDay(d, today)) return 'Today'
  const yest = new Date(today)
  yest.setDate(today.getDate() - 1)
  if (isSameDay(d, yest)) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })
}

export default function ActivityModal({ onClose }: Props) {
  const [entries, setEntries] = useState<AuditEntry[]>([])
  const [retentionDays, setRetentionDays] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [viaFilter, setViaFilter] = useState<'all' | AuditVia>('all')
  const backdropRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/audit', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to load activity')
      setEntries(data.entries ?? [])
      setRetentionDays(data.retentionDays ?? null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load activity')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target === backdropRef.current) onClose()
  }

  const shown = viaFilter === 'all' ? entries : entries.filter((e) => e.via === viaFilter)
  const hasKeyEntries = entries.some((e) => e.via === 'api-key')

  let lastDay = ''

  return (
    <div
      ref={backdropRef}
      className="anim-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={handleBackdrop}
    >
      <div className="anim-pop bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 text-sm max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between mb-1">
          <h2 className="font-semibold text-base flex items-center gap-2">
            <History size={16} /> Activity
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded-sm hover:bg-[var(--tab-hover)] text-[var(--icon-muted)]"
          >
            <X size={16} />
          </button>
        </div>

        <p className="text-[11px] text-[var(--icon-muted)] mb-3">
          Changes to your vault
          {retentionDays ? ` over the last ${retentionDays} days` : ''}. Older entries are deleted
          automatically.
        </p>

        {hasKeyEntries && (
          <div className="flex items-center gap-1 mb-3">
            {(['all', 'session', 'api-key'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setViaFilter(f)}
                className={`text-[11px] px-2 py-1 rounded-sm border ${
                  viaFilter === f
                    ? 'border-[var(--accent)] text-[var(--accent)]'
                    : 'border-[var(--border)] text-[var(--icon-muted)] hover:bg-[var(--tab-hover)]'
                }`}
              >
                {f === 'all' ? 'All' : VIA[f].label}
              </button>
            ))}
          </div>
        )}

        {error && (
          <p className="text-danger text-xs border border-danger/30 rounded-sm px-2 py-1.5 mb-2">{error}</p>
        )}

        <div className="overflow-y-auto -mx-1 px-1">
          {loading ? (
            <p className="text-[var(--icon-muted)] flex items-center gap-2 py-3">
              <Loader2 size={14} className="animate-spin" /> Loading…
            </p>
          ) : shown.length === 0 ? (
            <p className="text-[var(--icon-muted)] text-xs py-3">No activity recorded yet.</p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {shown.map((e, i) => {
                const meta = ACTIONS[e.action] ?? { icon: FilePen, label: e.action }
                const Icon = meta.icon
                const ViaIcon = VIA[e.via]?.icon ?? Globe
                const day = dayLabel(e.ts)
                const showDay = day !== lastDay
                lastDay = day
                return (
                  <li key={`${e.ts}-${i}`}>
                    {showDay && (
                      <div className="text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] pt-3 pb-1">
                        {day}
                      </div>
                    )}
                    <div className="flex items-start gap-2.5 py-1.5 border-b border-[var(--border)]/50">
                      <Icon size={14} className={`mt-0.5 shrink-0 ${meta.tone ?? 'text-[var(--icon-muted)]'}`} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate" title={e.toPath ? `${e.path} → ${e.toPath}` : e.path}>
                          <span className="text-[var(--icon-muted)]">{meta.label} </span>
                          <span className="font-medium">{e.toPath ?? e.path}</span>
                        </div>
                        {e.toPath && (
                          <div className="text-[11px] text-[var(--icon-muted)] truncate">
                            from {e.path}
                          </div>
                        )}
                        <div className="text-[11px] text-[var(--icon-muted)] flex items-center gap-1.5 flex-wrap">
                          <span title={new Date(e.ts).toLocaleString()}>{fmtWhen(e.ts)}</span>
                          <span>·</span>
                          <span className="flex items-center gap-1">
                            <ViaIcon size={10} />
                            {e.via === 'api-key' ? e.keyLabel ?? 'API key' : VIA[e.via]?.label ?? e.via}
                          </span>
                          {e.count && e.count > 1 && (
                            <>
                              <span>·</span>
                              <span title={e.firstTs ? `since ${new Date(e.firstTs).toLocaleString()}` : undefined}>
                                ×{e.count}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
