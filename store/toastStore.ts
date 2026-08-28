import { create } from 'zustand'

export type ToastType = 'error' | 'warning' | 'info'

/**
 * Which corner the toast appears in. Defaults to `bottom-right`; `bottom-left`
 * is for messages that answer an action taken in the sidebar, so the reply
 * lands next to where the user is already looking rather than across the screen.
 */
export type ToastPlacement = 'bottom-right' | 'bottom-left'

export interface Toast {
  id: number
  type: ToastType
  message: string
  placement: ToastPlacement
}

interface ToastStore {
  toasts: Toast[]
  add: (type: ToastType, message: string, placement?: ToastPlacement) => void
  remove: (id: number) => void
}

let nextId = 1

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  add: (type, message, placement = 'bottom-right') => {
    const id = nextId++
    set((s) => ({ toasts: [...s.toasts, { id, type, message, placement }] }))
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }, 4000)
  },
  remove: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))

export function useToast() {
  const add = useToastStore((s) => s.add)
  return {
    error: (msg: string, placement?: ToastPlacement) => add('error', msg, placement),
    warning: (msg: string, placement?: ToastPlacement) => add('warning', msg, placement),
    info: (msg: string, placement?: ToastPlacement) => add('info', msg, placement),
  }
}
