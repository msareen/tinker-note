import crypto from 'node:crypto'
import {
  b64u,
  decryptAttachmentWithVaultKey,
  decryptEnvelopeWithVaultKey,
  fromB64u,
  unwrapVaultKey,
  vaultKeyMatchesIdentity,
  wrapVaultKeyForPublicKey,
  x25519PublicFromPrivate,
} from '@/connected-lib/src/crypto'
import type { VaultDeviceWrap, VaultFile } from '@/types/api'

/**
 * Server-managed encryption: the server holds one more wrapped copy of a
 * user's Vault Key (`VaultFile.wraps.server`), so it can unlock the vault for
 * that user — but only when the user chose `access: 'server-managed'`. A
 * zero-knowledge vault has no server copy, and nothing here can open it.
 *
 * ## Keys
 *
 * `SERVER_VAULT_KEY` is a 32-byte **master seed** (base64url), kept outside
 * `ORGANIZER_DIR` so a copy of the notes folder alone stays unreadable. It is
 * never used directly: each user gets their own X25519 key pair,
 *
 *     userSeed = HKDF-SHA256(seed, salt = kid, info = "tnk.v1.server-wrap\n" + email)
 *
 * so a server copy moved from one user's `.vault.json` into another's can't be
 * opened as the second user, and the server key can be rotated user by user.
 * The email is the lowercased account email — the same id
 * `getUserDataDir(email)` resolves — and always comes from the verified session
 * or API key, never from a request body.
 *
 * `SERVER_VAULT_KEY_ID` names the seed (default `sk1`). During a rotation the
 * old seed goes in `SERVER_VAULT_KEY_PREVIOUS` as `<kid>:<seed>`; a copy made
 * under it still opens, and {@link rewrapIfOutdated} re-makes it under the
 * current one.
 *
 * ## Limit
 *
 * Whoever holds the master seed *and* the notes folder can read every
 * server-managed vault on this server. Zero-knowledge vaults are not exposed.
 *
 * ## Caching
 *
 * An unwrapped Vault Key is cached in memory only, per user, for
 * {@link CACHE_TTL_MS}, and dropped whenever that user's vault changes
 * ({@link forgetServerUnlock}). It is never logged or written anywhere.
 */

const INFO_SERVER_WRAP = 'tnk.v1.server-wrap'
const CACHE_TTL_MS = 10 * 60_000

interface ServerSeed {
  kid: string
  seed: Buffer
}

export class ServerVaultError extends Error {
  constructor(
    public readonly code:
      | 'server-key-not-configured'
      | 'not-server-managed'
      | 'server-copy-missing'
      | 'server-copy-wrong-user'
      | 'server-copy-unknown-key'
      | 'server-copy-invalid',
    message?: string,
  ) {
    super(message ?? code)
    this.name = 'ServerVaultError'
  }
}

function parseSeed(raw: string, what: string): Buffer {
  const seed = fromB64u(raw.trim())
  if (seed.length !== 32) throw new Error(`${what} must be 32 bytes, base64url-encoded`)
  return seed
}

/** The configured seeds: current first, then the previous one (if any). Empty when not configured. */
export function serverSeeds(): ServerSeed[] {
  const out: ServerSeed[] = []
  const current = process.env.SERVER_VAULT_KEY
  if (current && current.trim()) {
    out.push({ kid: (process.env.SERVER_VAULT_KEY_ID || 'sk1').trim(), seed: parseSeed(current, 'SERVER_VAULT_KEY') })
  }
  const previous = process.env.SERVER_VAULT_KEY_PREVIOUS
  if (previous && previous.includes(':')) {
    const i = previous.indexOf(':')
    out.push({ kid: previous.slice(0, i).trim(), seed: parseSeed(previous.slice(i + 1), 'SERVER_VAULT_KEY_PREVIOUS') })
  }
  return out
}

export function isServerKeyConfigured(): boolean {
  return serverSeeds().length > 0
}

/** Generates a fresh master seed, base64url — what `bun run setup` writes to `SERVER_VAULT_KEY`. */
export function generateServerSeed(): string {
  return b64u(crypto.randomBytes(32))
}

function userPrivateKey(seed: ServerSeed, email: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', seed.seed, Buffer.from(seed.kid, 'utf-8'), Buffer.from(`${INFO_SERVER_WRAP}\n${email.toLowerCase()}`, 'utf-8'), 32),
  )
}

/** This user's server public key under the current seed — what a client wraps the Vault Key to. */
export function serverPublicKeyFor(email: string): { kid: string; pub: string } {
  const [current] = serverSeeds()
  if (!current) throw new ServerVaultError('server-key-not-configured')
  return { kid: current.kid, pub: b64u(x25519PublicFromPrivate(userPrivateKey(current, email))) }
}

function seedForKid(kid: string): ServerSeed | undefined {
  return serverSeeds().find((s) => s.kid === kid)
}

/**
 * Opens a server copy for `email` and returns the raw Vault Key. Checks, in
 * order: the server key is configured, the copy names a key this server has,
 * the copy was made for **this** user's public key (a copy pasted in from
 * another user's vault is refused here, before any decryption), and that it
 * decrypts.
 */
export function openServerCopy(email: string, wrap: VaultDeviceWrap): Buffer {
  if (!isServerKeyConfigured()) throw new ServerVaultError('server-key-not-configured')
  const seed = wrap.keyId ? seedForKid(wrap.keyId) : undefined
  if (!seed) throw new ServerVaultError('server-copy-unknown-key')
  const priv = userPrivateKey(seed, email)
  const expectedPub = x25519PublicFromPrivate(priv)
  const claimedPub = fromB64u(wrap.pub)
  if (claimedPub.length !== expectedPub.length || !crypto.timingSafeEqual(claimedPub, expectedPub)) {
    throw new ServerVaultError('server-copy-wrong-user')
  }
  try {
    return unwrapVaultKey(priv, wrap)
  } catch {
    throw new ServerVaultError('server-copy-invalid')
  }
}

/**
 * Checks a vault a client is about to store in server-managed mode: the server
 * copy must open for this user **and** hold the vault's real key (it decrypts
 * the vault identity). Without this a buggy client could store a copy the
 * server can open but that unlocks nothing — or a key for some other vault.
 */
export function verifyServerCopy(email: string, vault: Pick<VaultFile, 'wraps' | 'identity'>): void {
  const wrap = vault.wraps.server
  if (!wrap) throw new ServerVaultError('server-copy-missing')
  const vk = openServerCopy(email, wrap)
  try {
    if (!vaultKeyMatchesIdentity(vk, vault.identity)) throw new ServerVaultError('server-copy-invalid')
  } finally {
    vk.fill(0)
  }
}

// ---------------------------------------------------------------------------
// Unlock with a short in-memory cache
// ---------------------------------------------------------------------------

interface CachedKey {
  vk: Buffer
  gen: number
  rev: number
  /** The server copy it was opened from: a vault replaced at the same `rev` (restored from a backup) never hits. */
  ct: string
  expiresAt: number
}

const cache = new Map<string, CachedKey>()

/** Drops the cached key for `email` — call on any change to that user's vault. */
export function forgetServerUnlock(email: string): void {
  const hit = cache.get(email.toLowerCase())
  if (hit) hit.vk.fill(0)
  cache.delete(email.toLowerCase())
}

/**
 * Returns the raw Vault Key for a server-managed vault, or throws
 * {@link ServerVaultError}. The returned buffer is a **copy**; the caller
 * should `fill(0)` it when done.
 */
export function unlockForUser(email: string, vault: VaultFile): { vk: Buffer; gen: number } {
  if (vault.access !== 'server-managed') throw new ServerVaultError('not-server-managed')
  if (!vault.wraps.server) throw new ServerVaultError('server-copy-missing')
  const key = email.toLowerCase()
  const hit = cache.get(key)
  if (hit && hit.rev === vault.rev && hit.ct === vault.wraps.server.ct && hit.expiresAt > Date.now()) return { vk: Buffer.from(hit.vk), gen: hit.gen }
  forgetServerUnlock(key)

  const vk = openServerCopy(key, vault.wraps.server)
  cache.set(key, { vk: Buffer.from(vk), gen: vault.gen, rev: vault.rev, ct: vault.wraps.server.ct, expiresAt: Date.now() + CACHE_TTL_MS })
  return { vk, gen: vault.gen }
}

/**
 * When the vault's server copy was made under a previous server key, returns a
 * new copy under the current one (the caller stores it); otherwise `null`.
 */
export function rewrapIfOutdated(email: string, vault: VaultFile, vk: Buffer): VaultDeviceWrap | null {
  const wrap = vault.wraps.server
  const [current] = serverSeeds()
  if (!wrap || !current || wrap.keyId === current.kid) return null
  const { pub } = serverPublicKeyFor(email)
  const fresh = wrapVaultKeyForPublicKey(vk, fromB64u(pub))
  return { ...wrap, ...fresh, pub, keyId: current.kid, createdAt: new Date().toISOString() }
}

/** Decrypts a note envelope for a server-managed vault (server search). */
export function decryptNoteForUser(email: string, vault: VaultFile, envelope: string): string {
  const { vk } = unlockForUser(email, vault)
  try {
    return decryptEnvelopeWithVaultKey(envelope, vk)
  } finally {
    vk.fill(0)
  }
}

/** Decrypts an encrypted attachment for a server-managed vault (AI transcription). */
export function decryptAttachmentForUser(
  email: string,
  vault: VaultFile,
  ciphertext: Buffer,
  meta: { wrappedKey: string; noncePrefix: string; plaintextSize: number },
  mediaId: string,
): Buffer {
  const { vk } = unlockForUser(email, vault)
  try {
    return decryptAttachmentWithVaultKey(ciphertext, meta, mediaId, vk)
  } finally {
    vk.fill(0)
  }
}
