import fs from 'fs/promises'
import path from 'path'
import { readUsers, writeUsers, getUserByEmail } from '@/lib/fileSystem'

/**
 * A programmatic API key record. Only the Ed25519 *public* key is stored
 * server-side; the private key lives solely in the client's env file.
 *
 * Records are persisted in `.api-keys.json` (a map keyed by `id`) at the
 * organizer root — kept separate from `.users.json`, which only references
 * keys by id via `UserEntry.apiKeyIds`.
 */
export interface ApiKeyRecord {
  id: string
  email: string // owning account (lowercased)
  label: string
  publicKey: string // PEM (SPKI)
  createdAt: string // ISO-8601
  expiresAt: string | null // ISO-8601, or null = never
  lastUsedAt?: string // ISO-8601
  revoked?: boolean
}

/** Metadata-only view (no key material) — safe to return to clients. */
export type ApiKeyMetadata = Omit<ApiKeyRecord, 'publicKey' | 'email'>

type ApiKeyStore = Record<string, ApiKeyRecord>

function storePath(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR environment variable is not set')
  return path.join(path.resolve(dir), '.api-keys.json')
}

async function readStore(): Promise<ApiKeyStore> {
  let raw: string
  try {
    raw = await fs.readFile(storePath(), 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw err
  }
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as ApiKeyStore) : {}
  } catch {
    return {}
  }
}

async function writeStore(store: ApiKeyStore): Promise<void> {
  await fs.writeFile(storePath(), JSON.stringify(store, null, 2), 'utf-8')
}

/** Adds the id to the user's `apiKeyIds` reference list in `.users.json`. */
async function linkKeyToUser(email: string, keyId: string): Promise<void> {
  const lc = email.toLowerCase()
  const users = await readUsers()
  const idx = users.findIndex((u) => u.email?.toLowerCase() === lc)
  if (idx < 0) throw new Error('User not found')
  const ids = users[idx].apiKeyIds ?? []
  if (!ids.includes(keyId)) {
    users[idx] = { ...users[idx], apiKeyIds: [...ids, keyId] }
    await writeUsers(users)
  }
}

/**
 * Creates a key record in `.api-keys.json` and references it from the user's
 * entry in `.users.json`.
 */
export async function addApiKey(
  email: string,
  entry: Omit<ApiKeyRecord, 'email'>
): Promise<void> {
  const store = await readStore()
  store[entry.id] = { ...entry, email: email.toLowerCase() }
  await writeStore(store)
  await linkKeyToUser(email, entry.id)
}

/** Returns all (non-deleted) key records for a user, via the reference list. */
export async function listApiKeys(email: string): Promise<ApiKeyRecord[]> {
  const user = await getUserByEmail(email)
  const ids = user?.apiKeyIds ?? []
  if (ids.length === 0) return []
  const store = await readStore()
  return ids.map((id) => store[id]).filter((r): r is ApiKeyRecord => Boolean(r))
}

/** Looks up a single key record by id (used during assertion verification). */
export async function findApiKeyById(keyId: string): Promise<ApiKeyRecord | undefined> {
  const store = await readStore()
  return store[keyId]
}

/** Marks a key revoked. Returns true if the key exists and is owned by `email`. */
export async function revokeApiKey(email: string, keyId: string): Promise<boolean> {
  const store = await readStore()
  const rec = store[keyId]
  if (!rec || rec.email !== email.toLowerCase()) return false
  store[keyId] = { ...rec, revoked: true }
  await writeStore(store)
  return true
}

/** Best-effort stamp of lastUsedAt; swallows errors (non-critical). */
export async function touchApiKey(keyId: string): Promise<void> {
  try {
    const store = await readStore()
    const rec = store[keyId]
    if (!rec) return
    store[keyId] = { ...rec, lastUsedAt: new Date().toISOString() }
    await writeStore(store)
  } catch {
    /* non-fatal */
  }
}
