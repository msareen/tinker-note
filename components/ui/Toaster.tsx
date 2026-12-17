'use client'

import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { prefersReducedMotion } from '@/lib/motion'
import { EXIT_MS } from '@/lib/presence'
import { useToastStore, type Toast, type ToastPlacement } from '@/store/toastStore'

const styles = {
  error: 'bg-danger/10 border-danger/40 text-danger',
  warning: 'bg-warning/10 border-warning/40 text-warning',
  info: 'bg-accent/10 border-accent/40 text-accent',
}

/** A toast on screen: one in the store, or one just removed and sliding out. */
type Shown = Toast & { leaving?: boolean }

const corners: Record<ToastPlacement, string> = {
  'bottom-right': 'bottom-4 right-4 items-end',
  'bottom-left': 'bottom-4 left-4 items-start',
}

function Stack({
  placement,
  toasts,
  onRemove,
}: {
  placement: ToastPlacement
  toasts: Shown[]
  onRemove: (id: number) => void
}) {
  if (toasts.length === 0) return null

  return (
    <div
      className={`fixed z-[9999] flex flex-col gap-2 max-w-sm w-[calc(100%-2rem)] pointer-events-none ${corners[placement]}`}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`${placement === 'bottom-left' ? 'anim-toast-l' : 'anim-toast-r'}${t.leaving ? (placement === 'bottom-left' ? ' anim-toast-l-out' : ' anim-toast-r-out') : ''} w-full rounded-lg bg-[var(--bg)] shadow-lg pointer-events-auto`}
        >
          <div className={`flex items-start gap-2 px-3 py-2.5 rounded-lg border text-sm ${styles[t.type]}`}>
            <span className="flex-1">{t.message}</span>
            <button
              className="shrink-0 opacity-60 hover:opacity-100 mt-0.5"
              onClick={() => onRemove(t.id)}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * The store drops a toast at once; this keeps a removed one on screen for EXIT_MS so it can slide
 * out where it was, then lets it go.
 */
function useLeavingToasts(toasts: Toast[]): Shown[] {
  const [leaving, setLeaving] = useState<Toast[]>([])
  const previous = useRef<Toast[]>(toasts)
  useEffect(() => {
    const gone = previous.current.filter((t) => !toasts.some((x) => x.id === t.id))
    previous.current = toasts
    if (gone.length === 0 || prefersReducedMotion()) return
    const ids = new Set(gone.map((t) => t.id))
    setLeaving((l) => [...l, ...gone])
    // Not cleared on re-render: each batch removes itself whatever else changes meanwhile.
    setTimeout(() => setLeaving((l) => l.filter((t) => !ids.has(t.id))), EXIT_MS)
  }, [toasts])
  return [...toasts, ...leaving.map((t) => ({ ...t, leaving: true }))].sort((a, b) => a.id - b.id)
}

export function Toaster() {
  const { toasts: current, remove } = useToastStore()
  const toasts = useLeavingToasts(current)

  if (toasts.length === 0) return null

  return (
    <>
      <Stack
        placement="bottom-left"
        toasts={toasts.filter((t) => t.placement === 'bottom-left')}
        onRemove={remove}
      />
      <Stack
        placement="bottom-right"
        toasts={toasts.filter((t) => t.placement !== 'bottom-left')}
        onRemove={remove}
      />
    </>
  )
}
