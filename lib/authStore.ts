import fs from 'fs/promises'
import path from 'path'
import { argon2id, argon2Verify } from 'hash-wasm'

/**
 * Server-side storage and verification for email/password login credentials
 * — `.auth.json` at the organizer root, keyed by lowercased email.
 *
 * This is deliberately its own file rather than a field on `.users.json`:
 * that file already has a documented lost-update problem (concurrent
 * read-modify-write from multiple routes), which is tolerable for approval
 * flags but not for credential state.
 *
 * **What this module verifies is `authProof`, never a password.** The
 * Vault Password itself is never transmitted; the client derives `authProof
 * = HKDF(Argon2id(password, salt), "tnk.v1.auth")` and only that ever
 * reaches the server (see `lib/crypto/keyring.ts#deriveLoginCredential`).
 * HKDF's domain separation is what makes this safe: holding `authProof`
 * (even a stolen `.auth.json`) doesn't let anyone compute `KEK`, which is
 * the sibling HKDF output that actually unwraps the Vault Key.
 *
 * The Argon2id re-hash here is cheap, low-cost insurance on top of that —
 * `authProof` is already 256 bits of HKDF output, not a guessable password,
 * so this isn't pulling weight as a memory-hard KDF the way the client-side
 * derivation does. It exists so a stolen `.auth.json` doesn't hand out a
 * directly bcrypt-free-replayable credential, at negligible cost per login.
 */

const AUTH_FILE = '.auth.json'

/** Cheap by design — see the module doc for why this doesn't need to be memory-hard. */
const SERVER_HASH_PARAMS = { iterations: 2, parallelism: 1, memorySize: 512 } as const

/** Wrong proofs from one (email, IP) pair before that pair is locked out. */
const MAX_FAILED_ATTEMPTS = 5
const BASE_LOCKOUT_MS = 30_000 // 30s
const MAX_LOCKOUT_MS = 30 * 60_000 // 30 min
/** Wrong proofs from one IP, across every email, before the IP is blocked for a while. */
const IP_FAILURE_CEILING = 30
const IP_FAILURE_WINDOW_MS = 15 * 60_000
/** Bound on remembered (email, IP) pairs and IPs, so a flood of fake emails can't grow memory. */
const MAX_TRACKED = 10_000

export interface AuthRecord {
  email: string
  /** Argon2id 'encoded' hash (PHC string — carries its own salt) of `authProof`. */
  authHash: string
  authAlg: 'argon2id'
  createdAt: string
  /** Legacy: lockout moved to in-memory per-(email, IP) tracking. Kept so old files and new records keep one shape. */
  failedAttempts: number
  /** ISO-8601, or `null` when not currently locked out. */
  lockedUntil: string | null
}

type AuthStoreFile = Record<string, AuthRecord>

/** Resolved fresh on every call, matching `lib/apiKeyStore.ts`'s convention for organizer-root stores. */
function authPath(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR environment variable is not set')
  return path.join(path.resolve(dir), AUTH_FILE)
}

async function readAuthStoreFile(): Promise<AuthStoreFile> {
  try {
    const raw = await fs.readFile(authPath(), 'utf-8')
    if (raw.trim() === '') return {}
    return JSON.parse(raw) as AuthStoreFile
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw err
  }
}

/**
 * Serializes every read-modify-write of `.auth.json` within this process.
 *
 * Every login attempt rewrites the whole file (failed-attempt counters), so two
 * writers at the same moment — even for different users — would each write back
 * the store as they read it, and one of them would silently lose its change: a
 * password change undone by a concurrent login, say, which locks the user out.
 * A promise chain is enough: the app runs as one Node process (pm2, a single
 * instance). Argon2 hashing is done *outside* the lock, so a slow hash never
 * holds up other logins.
 */
let authStoreQueue: Promise<unknown> = Promise.resolve()

function withAuthStoreLock<T>(fn: (store: AuthStoreFile) => Promise<T> | T): Promise<T> {
  const run = authStoreQueue.then(async () => fn(await readAuthStoreFile()))
  authStoreQueue = run.catch(() => {})
  return run
}

/** Atomic write — unique temp file, then rename, same pattern as `lib/appState.ts`/`lib/vaultStore.ts`. */
async function writeAuthStoreFile(store: AuthStoreFile): Promise<void> {
  const target = authPath()
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await fs.writeFile(tmp, JSON.stringify(store, null, 2), 'utf-8')
    await fs.rename(tmp, target)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

export async function getAuthRecord(email: string): Promise<AuthRecord | undefined> {
  const store = await readAuthStoreFile()
  return store[email.toLowerCase()]
}

/**
 * Creates or updates the record for `email`, hashing `authProof` fresh and
 * clearing any lockout. An existing record is **merged**, not replaced, so
 * fields this call doesn't own (`createdAt`, anything added later) survive.
 */
export async function setAuthRecord(email: string, authProof: string): Promise<void> {
  const lower = email.toLowerCase()
  const authHash = await argon2id({
    password: authProof,
    salt: crypto.getRandomValues(new Uint8Array(16)),
    ...SERVER_HASH_PARAMS,
    hashLength: 32,
    outputType: 'encoded',
  })
  await withAuthStoreLock(async (store) => {
    const existing = store[lower]
    store[lower] = {
      ...existing,
      email: lower,
      authHash,
      authAlg: 'argon2id',
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      failedAttempts: 0,
      lockedUntil: null,
    }
    await writeAuthStoreFile(store)
  })
  for (const key of [...pairFailures.keys()]) if (key.startsWith(`${lower}\n`)) pairFailures.delete(key)
}

interface FailureState {
  count: number
  lockedUntil: number
  /** Last failure, for eviction and for forgetting an old streak. */
  lastAt: number
}

/**
 * Failed-proof bookkeeping, in memory and **per (email, IP)**.
 *
 * The old counter lived on the account record, so anyone who knew an email
 * could type five wrong proofs and hold the owner out for up to 30 minutes
 * (S-08). Keyed on the pair, an attacker only ever locks their own address; the
 * owner on another network is unaffected. A per-IP ceiling across emails stops
 * one address from walking a list of accounts. Nothing here is persisted: a
 * restart forgets it, which costs an attacker nothing they didn't already have
 * (the proof is 256 bits; this exists to bound hashing work, not to protect a
 * guessable secret).
 */
const pairFailures = new Map<string, FailureState>()
const ipFailures = new Map<string, { count: number; resetAt: number }>()

function pairKey(email: string, ip: string): string {
  return `${email}\n${ip}`
}

function evictOldest<V extends { lastAt?: number; resetAt?: number }>(map: Map<string, V>): void {
  if (map.size < MAX_TRACKED) return
  const now = Date.now()
  for (const [k, v] of map) {
    if ((v.resetAt ?? 0) && (v.resetAt as number) <= now) map.delete(k)
  }
  // Still full: drop the oldest-inserted entries (Map iterates in insertion order).
  for (const k of map.keys()) {
    if (map.size < MAX_TRACKED) break
    map.delete(k)
  }
}

function ipBlockedUntil(ip: string): number | null {
  const entry = ipFailures.get(ip)
  if (!entry) return null
  if (entry.resetAt <= Date.now()) {
    ipFailures.delete(ip)
    return null
  }
  return entry.count >= IP_FAILURE_CEILING ? entry.resetAt : null
}

function recordIpFailure(ip: string): void {
  const now = Date.now()
  const entry = ipFailures.get(ip)
  if (!entry || entry.resetAt <= now) {
    evictOldest(ipFailures)
    ipFailures.set(ip, { count: 1, resetAt: now + IP_FAILURE_WINDOW_MS })
  } else {
    entry.count += 1
  }
}

function recordPairFailure(email: string, ip: string): string | undefined {
  const key = pairKey(email, ip)
  const now = Date.now()
  let state = pairFailures.get(key)
  if (!state) {
    evictOldest(pairFailures)
    state = { count: 0, lockedUntil: 0, lastAt: now }
    pairFailures.set(key, state)
  }
  state.count += 1
  state.lastAt = now
  if (state.count >= MAX_FAILED_ATTEMPTS) {
    state.lockedUntil = now + Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * 2 ** (state.count - MAX_FAILED_ATTEMPTS))
    return new Date(state.lockedUntil).toISOString()
  }
  return undefined
}

/** Removes `email`'s login record (an expired, never-approved registration). */
export async function deleteAuthRecord(email: string): Promise<void> {
  const lower = email.toLowerCase()
  await withAuthStoreLock(async (store) => {
    if (!(lower in store)) return
    delete store[lower]
    await writeAuthStoreFile(store)
  })
}

/** Test hook: forget every failure counter (the stores are process-wide). */
export function resetFailureTracking(): void {
  pairFailures.clear()
  ipFailures.clear()
}

/**
 * A real hash of a throwaway value, verified against when the account doesn't
 * exist, so "no such account" costs the same Argon2 work as "wrong proof".
 */
let decoyHash: Promise<string> | null = null
function decoy(): Promise<string> {
  decoyHash ??= argon2id({
    password: 'tnk-decoy-proof',
    salt: crypto.getRandomValues(new Uint8Array(16)),
    ...SERVER_HASH_PARAMS,
    hashLength: 32,
    outputType: 'encoded',
  })
  return decoyHash
}

/**
 * Verifies `authProof` against the stored record.
 *
 * Failures are counted per (email, `ip`) and per `ip` — see {@link pairFailures}.
 * A locked pair, or a blocked IP, is refused without hashing anything (that
 * the *caller* is blocked is not secret; whether the *account exists* is, and
 * `POST /api/auth/salt`'s decoy salt plus the dummy verify below protect that).
 * A success clears that pair's counter and nothing else, so a correct proof
 * from another address still works while an attacker's address is locked.
 *
 * `ip` defaults to a single shared bucket for callers that don't know it.
 */
export async function verifyAndTrack(
  email: string,
  authProof: string,
  ip = 'unknown',
): Promise<{ ok: boolean; lockedUntil?: string }> {
  const lower = email.toLowerCase()

  const blockedUntil = ipBlockedUntil(ip)
  if (blockedUntil) return { ok: false, lockedUntil: new Date(blockedUntil).toISOString() }

  const pair = pairFailures.get(pairKey(lower, ip))
  if (pair && pair.lockedUntil > Date.now()) {
    return { ok: false, lockedUntil: new Date(pair.lockedUntil).toISOString() }
  }

  const snapshot = (await readAuthStoreFile())[lower]
  if (!snapshot) {
    // Same work as a wrong proof, and it counts against the caller's IP.
    await argon2Verify({ password: authProof, hash: await decoy() }).catch(() => false)
    recordIpFailure(ip)
    return { ok: false }
  }

  const valid = await argon2Verify({ password: authProof, hash: snapshot.authHash }).catch(() => false)

  // The password changed while this attempt was being verified: the result was
  // computed against a hash that is no longer current, so it proves nothing
  // either way. Fail it without counting it.
  const current = (await readAuthStoreFile())[lower]
  if (!current || current.authHash !== snapshot.authHash) return { ok: false }

  if (valid) {
    pairFailures.delete(pairKey(lower, ip))
    return { ok: true }
  }

  recordIpFailure(ip)
  return { ok: false, lockedUntil: recordPairFailure(lower, ip) }
}

/**
 * Replaces `email`'s stored hash with a fresh one for `newAuthProof`,
 * clearing any lockout. Used by password change — verifying the *old*
 * `authProof` first is the caller's responsibility (`PUT /api/auth/password`),
 * since that's the "prove you know the current password" step.
 */
export async function replaceAuthProof(email: string, newAuthProof: string): Promise<void> {
  await setAuthRecord(email, newAuthProof)
}

/** Test hook: resolves once every queued `.auth.json` write has finished. */
export function authStoreIdle(): Promise<void> {
  return authStoreQueue.then(() => {})
}
