'use client'

import { useEffect, useRef, useCallback } from 'react'
import { runSyncPass } from '@/lib/backend/sync/syncEngine'

const SYNC_INTERVAL_MS = 30_000

/**
 * Runs the sync engine (`lib/backend/sync/syncEngine.ts`) on mount, every 30
 * seconds, and whenever the browser fires 'online'.
 *
 * Returns `{ runSync }` so the diagnostics UI can trigger a manual sync.
 */
export function useSyncLoop(onSyncComplete?: () => void) {
  const syncingRef = useRef(false)

  const runSync = useCallback(async () => {
    if (syncingRef.current) return
    syncingRef.current = true
    try {
      if (await runSyncPass()) onSyncComplete?.()
    } finally {
      syncingRef.current = false
    }
  }, [onSyncComplete])

  useEffect(() => {
    runSync()
    const interval = setInterval(runSync, SYNC_INTERVAL_MS)
    window.addEventListener('online', runSync)
    return () => {
      clearInterval(interval)
      window.removeEventListener('online', runSync)
    }
  }, [runSync])

  return { runSync }
}
