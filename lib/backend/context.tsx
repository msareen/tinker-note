import { useSyncExternalStore } from 'react'
import { backend, subscribeBackend } from '@/lib/activeBackend'
import type { BackendCapabilities, NotesBackend } from './types'

/** The active backend, re-rendering the caller if it is swapped. */
export function useBackend(): NotesBackend {
  return useSyncExternalStore(subscribeBackend, backend, backend)
}

/** What the active backend supports, so UI can hide what it can't do. */
export function useCapabilities(): BackendCapabilities {
  return useBackend().capabilities
}
