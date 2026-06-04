/**
 * docCache.ts — IndexedDB-backed document cache with conflict resolution.
 *
 * ## Storage
 * DB: `tinker-note-docs`  Store: `documents`  Key: `path`
 *
 * ## DocRecord fields
 * - path              — file path (IDB key)
 * - content           — last known content (either from server or local edits)
 * - serverMtime       — Unix seconds from the last successful server sync
 * - localMtime        — Unix seconds (Date.now/1000) of the last local edit
 * - isDirty           — true if local edits have not yet been saved to server
 * - editStartServerMtime — serverMtime captured on the FIRST dirty keystroke of
 *                          an editing session; cleared on successful save.
 *                          This is the "base" used to detect real server conflicts.
 *
 * ## Conflict resolution — resolveSync()
 *
 * Called during background revalidation after showing cached content immediately.
 * Inputs: the cached IDB record, the server response (content + mtime), and the
 * current in-memory tab state (content + isDirty).
 *
 * Decision tree:
 *
 *   serverMtime <= cached.serverMtime
 *     → 'noop'  (server hasn't moved since last sync)
 *
 *   tab is clean (!isDirty)
 *     → 'server-wins'  (no local changes, always take server)
 *
 *   content identical
 *     → 'clear-dirty'  (save landed silently, just sync mtime)
 *
 *   serverMtime <= editStartServerMtime   (no real conflict)
 *     → 'local-wins'  (server unchanged since editing began, local is safe)
 *
 *   serverMtime > editStartServerMtime   (real conflict)
 *     serverContent.length >= localContent.length  → 'server-wins'
 *     localContent.length  >  serverContent.length → 'conflict-prompt'
 *       (user must decide — we never silently discard more local content)
 *
 * Files involved:
 *   - lib/docCache.ts          (this file — all IDB ops + resolveSync)
 *   - hooks/useOpenFile.ts     (calls resolveSync, applies store + IDB side-effects)
 *   - hooks/useEditor.ts       (calls updateDocOnEdit / updateDocOnSave)
 *   - hooks/useFileTree.ts     (calls clearAllDocs on Refresh)
 *   - store/editorStore.ts     (conflict: ConflictState | null drives ConflictDialog)
 *   - components/ui/ConflictDialog.tsx  (shown when resolveSync returns 'conflict-prompt')
 */

import { openDB } from '@/lib/db'

const STORE_NAME = 'documents'

export interface DocRecord {
  path: string
  content: string
  serverMtime: number
  localMtime: number
  isDirty: boolean
  editStartServerMtime?: number
}

export type SyncDecision =
  | { action: 'noop' }
  | { action: 'server-wins'; content: string; mtime: number }
  | { action: 'clear-dirty'; mtime: number }
  | { action: 'local-wins' }
  | { action: 'conflict-prompt'; serverContent: string; serverMtime: number }

// ─── Public IDB operations ───────────────────────────────────────────────────

export async function getDoc(path: string): Promise<DocRecord | undefined> {
  try {
    const db = await openDB()
    return await new Promise((resolve, reject) => {
      const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(path)
      req.onsuccess = () => resolve(req.result as DocRecord | undefined)
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[docCache] getDoc error:', err)
    return undefined
  }
}

export async function putDoc(record: DocRecord): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(record)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[docCache] putDoc error:', err)
  }
}

/**
 * Called on every edit keystroke.
 * First dirty keystroke of a session captures serverMtime as editStartServerMtime.
 * Subsequent keystrokes preserve that base so conflict detection stays accurate.
 */
export async function updateDocOnEdit(path: string, content: string): Promise<void> {
  try {
    const existing = await getDoc(path)
    const base: DocRecord = existing ?? {
      path,
      content,
      serverMtime: 0,
      localMtime: 0,
      isDirty: false,
    }
    const editStartServerMtime = base.isDirty
      ? base.editStartServerMtime   // already editing — keep original base
      : base.serverMtime            // first dirty keystroke — capture base now
    await putDoc({
      ...base,
      content,
      localMtime: Math.floor(Date.now() / 1000),
      isDirty: true,
      editStartServerMtime,
    })
  } catch (err) {
    console.error('[docCache] updateDocOnEdit error:', err)
  }
}

/**
 * Called after a successful save. Clears dirty state and editStartServerMtime.
 */
export async function updateDocOnSave(path: string, mtime: number): Promise<void> {
  try {
    const existing = await getDoc(path)
    if (!existing) return
    await putDoc({
      ...existing,
      serverMtime: mtime,
      localMtime: mtime,
      isDirty: false,
      editStartServerMtime: undefined,
    })
  } catch (err) {
    console.error('[docCache] updateDocOnSave error:', err)
  }
}

/**
 * Moves the IDB record from oldPath to newPath. Called after a successful file rename
 * so conflict detection continues to work correctly on the renamed tab.
 */
export async function renameDoc(oldPath: string, newPath: string): Promise<void> {
  try {
    const existing = await getDoc(oldPath)
    if (!existing) return
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const putReq = store.put({ ...existing, path: newPath })
      putReq.onsuccess = () => {
        const delReq = store.delete(oldPath)
        delReq.onsuccess = () => resolve()
        delReq.onerror = () => reject(delReq.error)
      }
      putReq.onerror = () => reject(putReq.error)
    })
  } catch (err) {
    console.error('[docCache] renameDoc error:', err)
  }
}

/**
 * Clears all cached documents. Called when the user hits the Refresh button
 * to force a full reload from server.
 */
export async function clearAllDocs(): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).clear()
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[docCache] clearAllDocs error:', err)
  }
}

// ─── Conflict resolution ─────────────────────────────────────────────────────

/**
 * Pure function — no side effects, no store access.
 * Determines what to do when a background server revalidation completes.
 *
 * @param cached         The IDB record for this path (may be undefined on first visit)
 * @param serverContent  Content returned by GET /api/files?path=
 * @param serverMtime    mtime returned by GET /api/files?path= (Unix seconds)
 * @param localContent   Current in-memory tab content
 * @param isDirty        Whether the tab has unsaved edits
 */
export function resolveSync(
  cached: DocRecord | undefined,
  serverContent: string,
  serverMtime: number,
  localContent: string,
  isDirty: boolean,
): SyncDecision {
  const lastSyncedMtime = cached?.serverMtime ?? 0

  // Server hasn't moved since last sync — nothing to do
  if (serverMtime <= lastSyncedMtime) {
    return { action: 'noop' }
  }

  // Tab is clean — server always wins
  if (!isDirty) {
    return { action: 'server-wins', content: serverContent, mtime: serverMtime }
  }

  // Content is identical — save already landed silently
  if (serverContent === localContent) {
    return { action: 'clear-dirty', mtime: serverMtime }
  }

  // editStartServerMtime is the serverMtime at the moment the user started
  // the current edit session. If the server hasn't moved past that point,
  // there is no real conflict — the user's edits are based on the latest server state.
  const editBase = cached?.editStartServerMtime ?? lastSyncedMtime
  if (serverMtime <= editBase) {
    return { action: 'local-wins' }
  }

  // Real conflict: server changed after the user started editing.
  // Server has more (or equal) content → server wins silently.
  // Local has more content → surface a prompt so the user decides.
  if (serverContent.length >= localContent.length) {
    return { action: 'server-wins', content: serverContent, mtime: serverMtime }
  }

  return { action: 'conflict-prompt', serverContent, serverMtime }
}
