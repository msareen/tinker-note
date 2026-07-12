'use client'

import { X } from 'lucide-react'
import { useToastStore } from '@/store/toastStore'

const styles = {
  error: 'bg-danger/10 border-danger/40 text-danger',
  warning: 'bg-warning/10 border-warning/40 text-warning',
  info: 'bg-accent/10 border-accent/40 text-accent',
}

export function Toaster() {
  const { toasts, remove } = useToastStore()

  if (toasts.length === 0) return null

  return (
    <div className="fixed bottom-4 right-4 z-[9999] flex flex-col gap-2 max-w-sm w-full pointer-events-none">
      {toasts.map((t) => (
        <div key={t.id} className="rounded-lg bg-[var(--bg)] shadow-lg pointer-events-auto">
          <div className={`flex items-start gap-2 px-3 py-2.5 rounded-lg border text-sm ${styles[t.type]}`}>
            <span className="flex-1">{t.message}</span>
            <button
              className="shrink-0 opacity-60 hover:opacity-100 mt-0.5"
              onClick={() => remove(t.id)}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
