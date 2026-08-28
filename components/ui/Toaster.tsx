'use client'

import { X } from 'lucide-react'
import { useToastStore, type Toast, type ToastPlacement } from '@/store/toastStore'

const styles = {
  error: 'bg-danger/10 border-danger/40 text-danger',
  warning: 'bg-warning/10 border-warning/40 text-warning',
  info: 'bg-accent/10 border-accent/40 text-accent',
}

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
  toasts: Toast[]
  onRemove: (id: number) => void
}) {
  if (toasts.length === 0) return null

  return (
    <div
      className={`fixed z-[9999] flex flex-col gap-2 max-w-sm w-[calc(100%-2rem)] pointer-events-none ${corners[placement]}`}
    >
      {toasts.map((t) => (
        <div key={t.id} className="w-full rounded-lg bg-[var(--bg)] shadow-lg pointer-events-auto">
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

export function Toaster() {
  const { toasts, remove } = useToastStore()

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
