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

/**
 * What to do when the backend answers 401: the connected shell registers one
 * (it signs the user out); a backend with no account never reports it.
 * Keeping this here means editor hooks don't import the auth client.
 */
type UnauthorizedHandler = (opts: { callbackUrl: string }) => void
let onUnauthorized: UnauthorizedHandler | null = null

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorized = handler
}

export function reportUnauthorized(opts: { callbackUrl?: string } = {}): void {
  onUnauthorized?.({ callbackUrl: opts.callbackUrl ?? '/login?error=AccessDenied' })
}

export function subscribeBackend(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
