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

const DB_NAME = 'tinker-note-docs'
const DB_VERSION = 4

let dbPromise: Promise<IDBDatabase> | null = null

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
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error)
    }
  })
  return dbPromise
}
