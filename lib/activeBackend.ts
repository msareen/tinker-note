/**
 * The backend the app is currently talking to. Non-React code (libs, stores,
 * sync) calls `backend()`; React code can use `useBackend()` from
 * `@/lib/backend/context`. Chosen once at startup (`setBackend`); the default
 * is the HTTP backend, which is what ships today.
 */
import { createHttpBackend } from '@/lib/backend/HttpBackend'
import type { NotesBackend } from '@/lib/backend/types'

let active: NotesBackend = createHttpBackend()
const listeners = new Set<() => void>()

export function backend(): NotesBackend {
  return active
}

export function setBackend(next: NotesBackend): void {
  active = next
  listeners.forEach((l) => l())
}

export function subscribeBackend(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
