'use client'

import { useEffect, useRef, useCallback } from 'react'
import { signOut } from 'next-auth/react'
import {
  getAllNotes,
  putNote,
  deleteNote,
  putSyncMeta,
} from '@/lib/noteCache'
import type { ManifestResponse } from '@/lib/manifest'
import type { FileContent } from '@/types'

const SYNC_INTERVAL_MS = 30_000

async function fetchNoteContent(path: string): Promise<{ content: string; mtime: number } | null> {
  try {
    const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`)
    if (!res.ok) return null
    const data: FileContent = await res.json()
    return { content: data.content, mtime: data.mtime }
  } catch {
    return null
  }
}

async function pushNote(path: string, content: string, mtime: number): Promise<boolean> {
  try {
    const res = await fetch('/api/files', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content, mtime }),
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Bidirectional sync loop.
 *
 * - Runs on mount, every 30 seconds, and whenever the browser fires 'online'.
 * - Manifest fetch doubles as the Pi health check — no separate ping needed.
 * - Dirty notes (written while Pi was offline) are pushed before pulling.
 * - Uses last-write-wins by mtime for conflict resolution.
 *
 * @param onSyncComplete Optional callback fired after each successful sync.
 *   AppShell passes refreshTree so the sidebar updates after push/pull cycles.
 */
export function useSyncLoop(onSyncComplete?: () => void) {
  const syncingRef = useRef(false)

  const runSync = useCallback(async () => {
    if (syncingRef.current) return
    syncingRef.current = true

    try {
      // ── Step 1: Fetch manifest (also serves as Pi health check) ──────────
      let manifest: ManifestResponse
      try {
        const res = await fetch('/api/manifest')
        if (res.status === 401) {
          signOut({ callbackUrl: '/login' })
          return
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        manifest = await res.json()
      } catch {
        await putSyncMeta({
          key: 'lastSync',
          manifestFetchedAt: Math.floor(Date.now() / 1000),
          piOnline: false,
        })
        return
      }

      const now = () => Math.floor(Date.now() / 1000)

      // ── Step 2: Push dirty notes first (offline edits) ───────────────────
      const allNotes = await getAllNotes()
      for (const note of allNotes.filter((n) => n.dirty)) {
        const ok = await pushNote(note.path, note.content, note.mtime)
        if (ok) {
          await putNote({ ...note, dirty: false, syncedAt: now() })
        }
      }

      // ── Step 3: Diff manifest against IndexedDB ───────────────────────────
      // Re-read after step 2 so push results are reflected
      const currentNotes = await getAllNotes()
      const clientMap = new Map(currentNotes.map((n) => [n.path, n]))
      const serverPaths = new Set(Object.keys(manifest.notes))
      let didWork = false

      for (const [serverPath, { mtime: serverMtime }] of Object.entries(manifest.notes)) {
        const client = clientMap.get(serverPath)

        if (!client) {
          // Note exists only on server — pull it
          const fetched = await fetchNoteContent(serverPath)
          if (fetched) {
            await putNote({
              path: serverPath,
              mtime: serverMtime,
              content: fetched.content,
              syncedAt: now(),
              dirty: false,
            })
            didWork = true
          }
        } else if (serverMtime > client.mtime && !client.dirty) {
          // Server is newer and client is clean — pull
          const fetched = await fetchNoteContent(serverPath)
          if (fetched) {
            await putNote({ ...client, mtime: serverMtime, content: fetched.content, syncedAt: now(), dirty: false })
            didWork = true
          }
        } else if (client.mtime > serverMtime) {
          // Client is newer — push
          const ok = await pushNote(client.path, client.content, client.mtime)
          if (ok) {
            await putNote({ ...client, dirty: false, syncedAt: now() })
            didWork = true
          }
        }
        // mtimes equal → no-op
      }

      // ── Step 4: Handle notes absent from manifest ─────────────────────────
      for (const client of currentNotes) {
        if (serverPaths.has(client.path)) continue

        if (client.dirty) {
          // Created/edited offline — push to recreate on server
          const ok = await pushNote(client.path, client.content, client.mtime)
          if (ok) {
            await putNote({ ...client, dirty: false, syncedAt: now() })
            didWork = true
          }
        } else {
          // Server deleted it — remove from IndexedDB
          await deleteNote(client.path)
          didWork = true
        }
      }

      // ── Step 5: Update sync state ─────────────────────────────────────────
      await putSyncMeta({
        key: 'lastSync',
        manifestFetchedAt: now(),
        piOnline: true,
      })

      if (didWork) onSyncComplete?.()
    } finally {
      syncingRef.current = false
    }
  }, [onSyncComplete])

  useEffect(() => {
    runSync()
    const interval = setInterval(runSync, SYNC_INTERVAL_MS)
    // Browser 'online' event triggers an immediate sync attempt on reconnect.
    // Note: this only means the device has *a* network connection — the
    // manifest fetch is still what confirms Pi reachability specifically.
    window.addEventListener('online', runSync)
    return () => {
      clearInterval(interval)
      window.removeEventListener('online', runSync)
    }
  }, [runSync])
}
