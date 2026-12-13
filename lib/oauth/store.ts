import fs from 'fs/promises'
import path from 'path'
import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { atomicWriteFile } from '@/lib/atomicWrite'

/**
 * Persistence for the OAuth server that lets web connectors (claude.ai,
 * ChatGPT, …) reach the remote MCP endpoint: the apps that registered
 * themselves ("clients") and what users have allowed them ("grants").
 *
 * One hidden file at the organizer root, `.oauth.json`, like `.api-keys.json`
 * (same atomic write, same in-process lock). It holds no note content and no
 * bearer secret: refresh tokens and client secrets are stored as SHA-256 of a
 * 256-bit random value (nothing to brute-force, so a plain hash is enough).
 * Authorization codes never touch disk (`lib/oauth/codes.ts`).
 */

export type ClientAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic'

export interface OAuthClient {
  id: string
  /** Self-reported by the app at registration — shown to the user, never trusted. */
  name: string
  redirectUris: string[]
  authMethod: ClientAuthMethod
  /** SHA-256 of the client secret, for a confidential client. */
  secretHash?: string
  createdAt: string
  lastUsedAt?: string
}

export interface OAuthGrant {
  id: string
  clientId: string
  email: string
  /** SHA-256 of the current refresh token. */
  refreshHash: string
  /** The one before it. Presenting it means a refresh token leaked: the whole grant is revoked. */
  prevRefreshHash?: string
  /** The access key currently in use, and the one before it (kept briefly for in-flight requests). */
  keyId: string
  prevKeyId?: string
  createdAt: string
  /** Last refresh (a connected app's activity shows through its key's `lastUsedAt`). */
  rotatedAt: string
  /** Idle expiry: slides forward on every refresh. */
  expiresAt: string
  /** Hard limit, however active. */
  maxExpiresAt: string
}

interface OAuthStore {
  clients: Record<string, OAuthClient>
  grants: Record<string, OAuthGrant>
}

/** Registration is open to anyone, so it is bounded: this many clients at most. */
export const MAX_CLIENTS = 500
/** A registered app nobody ever authorized is dropped after this long. */
const UNUSED_CLIENT_TTL_MS = 7 * 24 * 60 * 60 * 1000

export class TooManyClientsError extends Error {}

function storePath(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR environment variable is not set')
  return path.join(path.resolve(dir), '.oauth.json')
}

async function readStore(): Promise<OAuthStore> {
  let raw: string
  try {
    raw = await fs.readFile(storePath(), 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { clients: {}, grants: {} }
    throw err
  }
  if (!raw.trim()) return { clients: {}, grants: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Same rule as `.api-keys.json`: never treat a corrupt file as empty.
    throw new Error('.oauth.json is not valid JSON — restore it from a backup')
  }
  const o = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<OAuthStore>
  return { clients: o.clients ?? {}, grants: o.grants ?? {} }
}

async function writeStore(store: OAuthStore): Promise<void> {
  await atomicWriteFile(storePath(), JSON.stringify(store, null, 2))
}

let queue: Promise<unknown> = Promise.resolve()
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.catch(() => {}).then(fn)
  queue = next.catch(() => {})
  return next
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function newSecret(): string {
  return randomBytes(32).toString('base64url')
}

export function hashMatches(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex')
  const y = Buffer.from(b, 'hex')
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}

// ── clients ─────────────────────────────────────────────────────────────────

/** Drops expired grants and apps nobody authorized. Mutates `store`. */
function prune(store: OAuthStore, now: number): void {
  for (const [id, g] of Object.entries(store.grants)) {
    if (Date.parse(g.expiresAt) < now || Date.parse(g.maxExpiresAt) < now) delete store.grants[id]
  }
  const used = new Set(Object.values(store.grants).map((g) => g.clientId))
  for (const [id, c] of Object.entries(store.clients)) {
    if (!used.has(id) && now - Date.parse(c.lastUsedAt ?? c.createdAt) > UNUSED_CLIENT_TTL_MS) delete store.clients[id]
  }
}

export async function registerClient(input: {
  name: string
  redirectUris: string[]
  authMethod: ClientAuthMethod
}): Promise<{ client: OAuthClient; secret?: string }> {
  return withLock(async () => {
    const store = await readStore()
    const now = Date.now()
    prune(store, now)
    if (Object.keys(store.clients).length >= MAX_CLIENTS) {
      // Make room by dropping the oldest app that has no grant.
      const used = new Set(Object.values(store.grants).map((g) => g.clientId))
      const idle = Object.values(store.clients)
        .filter((c) => !used.has(c.id))
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0]
      if (!idle) throw new TooManyClientsError('Too many registered apps')
      delete store.clients[idle.id]
    }
    const secret = input.authMethod === 'none' ? undefined : newSecret()
    const client: OAuthClient = {
      id: `tnc_${randomBytes(16).toString('base64url')}`,
      name: input.name,
      redirectUris: input.redirectUris,
      authMethod: input.authMethod,
      ...(secret ? { secretHash: sha256Hex(secret) } : {}),
      createdAt: new Date(now).toISOString(),
    }
    store.clients[client.id] = client
    await writeStore(store)
    return { client, ...(secret ? { secret } : {}) }
  })
}

export async function getClient(id: string): Promise<OAuthClient | undefined> {
  const store = await readStore()
  return Object.hasOwn(store.clients, id) ? store.clients[id] : undefined
}

// ── grants ──────────────────────────────────────────────────────────────────

export async function createGrant(grant: OAuthGrant): Promise<void> {
  await withLock(async () => {
    const store = await readStore()
    prune(store, Date.now())
    store.grants[grant.id] = grant
    const client = store.clients[grant.clientId]
    if (client) store.clients[client.id] = { ...client, lastUsedAt: new Date().toISOString() }
    await writeStore(store)
  })
}

export type RefreshLookup =
  | { kind: 'ok'; grant: OAuthGrant }
  | { kind: 'reused'; grant: OAuthGrant }
  | { kind: 'unknown' }

/** Finds the grant a refresh token belongs to (current, or a rotated-out one). */
export async function findGrantByRefreshToken(token: string): Promise<RefreshLookup> {
  const h = sha256Hex(token)
  const store = await readStore()
  for (const g of Object.values(store.grants)) {
    if (hashMatches(g.refreshHash, h)) return { kind: 'ok', grant: g }
    if (g.prevRefreshHash && hashMatches(g.prevRefreshHash, h)) return { kind: 'reused', grant: g }
  }
  return { kind: 'unknown' }
}

export async function getGrant(id: string): Promise<OAuthGrant | undefined> {
  const store = await readStore()
  return Object.hasOwn(store.grants, id) ? store.grants[id] : undefined
}

/** Replaces a grant's rotating fields. Returns false when it no longer exists (revoked meanwhile). */
export async function updateGrant(id: string, patch: Partial<OAuthGrant>): Promise<boolean> {
  return withLock(async () => {
    const store = await readStore()
    const g = store.grants[id]
    if (!g) return false
    store.grants[id] = { ...g, ...patch, id: g.id, clientId: g.clientId, email: g.email }
    await writeStore(store)
    return true
  })
}

export async function deleteGrant(id: string, email?: string): Promise<OAuthGrant | undefined> {
  return withLock(async () => {
    const store = await readStore()
    const g = store.grants[id]
    if (!g || (email && g.email !== email.toLowerCase())) return undefined
    delete store.grants[id]
    await writeStore(store)
    return g
  })
}

export async function listGrants(email: string): Promise<{ grant: OAuthGrant; clientName: string }[]> {
  const store = await readStore()
  const now = Date.now()
  return Object.values(store.grants)
    .filter((g) => g.email === email.toLowerCase() && Date.parse(g.expiresAt) > now && Date.parse(g.maxExpiresAt) > now)
    .map((grant) => ({ grant, clientName: store.clients[grant.clientId]?.name ?? 'Unknown app' }))
    .sort((a, b) => Date.parse(b.grant.createdAt) - Date.parse(a.grant.createdAt))
}
