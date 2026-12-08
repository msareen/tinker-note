import fs from 'fs/promises'
import path from 'path'
import { readUsers, writeUsers, getUserByEmail } from '@/lib/fileSystem'
import { auditCutoffMs, auditRetentionDays } from '@/lib/audit'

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
  revokedAt?: string // ISO-8601, set when revoked — the retention clock
  /**
   * `'remote-mcp'` for a key minted for the remote MCP endpoint (`/mcp`). Such
   * a key is sent to a server with every request, so it never carries a key
   * that can open a zero-knowledge vault, and the app only honours it on the
   * routes the MCP tools use, while the account allows remote MCP
   * (`lib/apiAuth.ts`). Absent for an ordinary (device) key.
   */
  scope?: 'remote-mcp'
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

/**
 * Returns a user's key records via the reference list, first purging any that
 * have aged past the retention window.
 */
export async function listApiKeys(email: string): Promise<ApiKeyRecord[]> {
  await pruneDeadKeys()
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

/**
 * Marks a key revoked. Returns true if the key exists and is owned by `email`.
 *
 * The record is kept as a tombstone rather than deleted so it stays visible in
 * the UI for the retention window (see {@link pruneDeadKeys}); revocation
 * itself takes effect immediately either way, since `verifyBearerAssertion`
 * rejects both a revoked record and a missing one.
 */
export async function revokeApiKey(email: string, keyId: string): Promise<boolean> {
  const store = await readStore()
  const rec = store[keyId]
  if (!rec || rec.email !== email.toLowerCase()) return false
  store[keyId] = { ...rec, revoked: true, revokedAt: new Date().toISOString() }
  await writeStore(store)
  return true
}

/** True once a revoked or expired key has aged past the retention window. */
function isPurgeable(rec: ApiKeyRecord, cutoff: number): boolean {
  if (rec.revoked) {
    // Pre-`revokedAt` records fall back to createdAt so they can still age out.
    const t = Date.parse(rec.revokedAt ?? rec.createdAt)
    return !Number.isFinite(t) || t < cutoff
  }
  if (rec.expiresAt) {
    const t = Date.parse(rec.expiresAt)
    return Number.isFinite(t) && t < cutoff
  }
  return false
}

/**
 * Deletes revoked/expired key records that have aged past the retention window
 * (`AUDIT_RETENTION_DAYS`, default 15) and unlinks them from their owner's
 * `apiKeyIds`. Returns the number of records removed.
 *
 * Called on the reads the user actually initiates — {@link listApiKeys} — and
 * after {@link revokeApiKey}, rather than from `findApiKeyById`, which runs on
 * every authenticated CLI request and must stay read-only.
 */
export async function pruneDeadKeys(): Promise<number> {
  const store = await readStore()
  const cutoff = auditCutoffMs()
  const dead = Object.values(store).filter((rec) => isPurgeable(rec, cutoff))
  if (dead.length === 0) return 0

  const deadIds = new Set(dead.map((r) => r.id))
  for (const id of deadIds) delete store[id]
  await writeStore(store)

  // Drop the dangling references from .users.json in one pass.
  const users = await readUsers()
  let touched = false
  const next = users.map((u) => {
    const ids = u.apiKeyIds
    if (!ids?.some((id) => deadIds.has(id))) return u
    touched = true
    return { ...u, apiKeyIds: ids.filter((id) => !deadIds.has(id)) }
  })
  if (touched) await writeUsers(next)

  return deadIds.size
}

/** The retention window, re-exported so callers needn't import the audit module. */
export { auditRetentionDays }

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
