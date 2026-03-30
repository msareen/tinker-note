'use client'

import { X } from 'lucide-react'
import { useToastStore } from '@/store/toastStore'

const styles = {
  error: 'bg-red-500/10 border-red-500/40 text-red-400',
  warning: 'bg-yellow-500/10 border-yellow-500/40 text-yellow-400',
  info: 'bg-blue-500/10 border-blue-500/40 text-blue-400',
}

export function Toaster() {
  const { toasts, remove } = useToastStore()

  if (toasts.length === 0) return null

  return (
    <div className="fixed bottom-4 right-4 z-[9999] flex flex-col gap-2 max-w-sm w-full pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`flex items-start gap-2 px-3 py-2.5 rounded border text-sm shadow-lg pointer-events-auto ${styles[t.type]}`}
        >
          <span className="flex-1">{t.message}</span>
          <button
            className="shrink-0 opacity-60 hover:opacity-100 mt-0.5"
            onClick={() => remove(t.id)}
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
