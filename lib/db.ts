/**
 * Shared IndexedDB connection for tinker-note-docs.
 *
 * Single source of truth for DB name, version, and store creation.
 * Both docCache and noteCache import openDB from here so the upgrade
 * path runs exactly once, in one place.
 *
 * Stores:
 *   documents (v1) — conflict-detection cache for open tabs (docCache.ts)
 *   notes     (v2) — bulk offline cache for the sync loop (noteCache.ts)
 *   meta      (v2) — sync state (piOnline, lastSync) (noteCache.ts)
 *   mutations (v3) — offline FIFO queue for create/delete/rename (mutationQueue.ts)
 *   vault     (v4) — this device's trusted-device X25519 keypair
 *                    (lib/crypto/device.ts). The private half is stored as a
 *                    non-extractable CryptoKey — IndexedDB's structured-clone
 *                    algorithm supports CryptoKey objects natively, and
 *                    non-extractability survives the round-trip, which is the
 *                    entire point: an XSS payload with IDB access can use the
 *                    key (unwrap the Vault Key) but can never read its bytes
 *                    back out (see keyring.ts's module doc on this property).
 */

let DB_NAME = 'tinker-note-docs'
const DB_VERSION = 4

let dbPromise: Promise<IDBDatabase> | null = null

/**
 * Chooses the database for this page load. A shell whose notes live somewhere
 * other than the server (Local mode) gives each location its own, so cached
 * content from one can never be shown for another. Must run before the first
 * `openDB()`; later calls are ignored.
 */
export function setDbName(name: string): void {
  if (!dbPromise) DB_NAME = name
}

export function openDB(): Promise<IDBDatabase> {
  if (typeof window === 'undefined') return Promise.reject(new Error('SSR'))
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('documents')) {
        db.createObjectStore('documents', { keyPath: 'path' })
      }
      if (!db.objectStoreNames.contains('notes')) {
        db.createObjectStore('notes', { keyPath: 'path' })
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains('mutations')) {
        db.createObjectStore('mutations', { keyPath: 'id', autoIncrement: true })
      }
      if (!db.objectStoreNames.contains('vault')) {
        db.createObjectStore('vault', { keyPath: 'key' })
      }
    }
    // An upgrade is blocked while another tab (or an installed PWA window)
    // still holds an older-version connection. Without this the open never
    // settles and every IDB caller — getDoc, getDeviceIdentity — hangs
    // forever ("Checking vault…", blank notes). Fail instead; callers treat
    // IDB failure as a cache miss. The upgrade still completes on its own
    // once the old connection closes.
    let settled = false
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      dbPromise = null
      reject(err)
    }
    const timer = setTimeout(() => fail(new Error('IndexedDB open timed out')), 5000)
    req.onblocked = () => {
      clearTimeout(timer)
      fail(new Error('IndexedDB upgrade blocked by another open tab'))
    }
    req.onsuccess = () => {
      clearTimeout(timer)
      const db = req.result
      // Let a future version's upgrade proceed instead of being blocked by us.
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      if (settled) {
        db.close()
        return
      }
      settled = true
      resolve(db)
    }
    req.onerror = () => {
      clearTimeout(timer)
      fail(req.error)
    }
  })
  return dbPromise
}
