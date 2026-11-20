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

const MAX_FAILED_ATTEMPTS = 5
const BASE_LOCKOUT_MS = 30_000 // 30s
const MAX_LOCKOUT_MS = 30 * 60_000 // 30 min

export interface AuthRecord {
  email: string
  /** Argon2id 'encoded' hash (PHC string — carries its own salt) of `authProof`. */
  authHash: string
  authAlg: 'argon2id'
  createdAt: string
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

/** Creates or replaces the record for `email`, hashing `authProof` fresh and clearing any lockout. */
export async function setAuthRecord(email: string, authProof: string): Promise<void> {
  const lower = email.toLowerCase()
  const authHash = await argon2id({
    password: authProof,
    salt: crypto.getRandomValues(new Uint8Array(16)),
    ...SERVER_HASH_PARAMS,
    hashLength: 32,
    outputType: 'encoded',
  })
  const store = await readAuthStoreFile()
  store[lower] = {
    email: lower,
    authHash,
    authAlg: 'argon2id',
    createdAt: new Date().toISOString(),
    failedAttempts: 0,
    lockedUntil: null,
  }
  await writeAuthStoreFile(store)
}

export function isLocked(record: AuthRecord): boolean {
  return record.lockedUntil !== null && new Date(record.lockedUntil).getTime() > Date.now()
}

/**
 * Verifies `authProof` against the stored record.
 *
 * On success, resets `failedAttempts`/`lockedUntil`. On failure, increments
 * `failedAttempts` and — once it reaches {@link MAX_FAILED_ATTEMPTS} — sets
 * an exponentially growing `lockedUntil` (capped), so repeated guessing gets
 * throttled harder the longer it continues rather than at a flat rate.
 *
 * Returns `false` immediately, without hashing anything, when the account is
 * already locked out — an intentional fast path: the account being locked is
 * not secret (a genuine user hitting it needs to know why they're blocked),
 * unlike whether the *account exists at all*, which `POST /api/auth/salt`'s
 * decoy salt protects separately.
 */
export async function verifyAndTrack(
  email: string,
  authProof: string,
): Promise<{ ok: boolean; lockedUntil?: string }> {
  const lower = email.toLowerCase()
  const store = await readAuthStoreFile()
  const record = store[lower]
  if (!record) return { ok: false }

  if (isLocked(record)) {
    return { ok: false, lockedUntil: record.lockedUntil! }
  }

  const valid = await argon2Verify({ password: authProof, hash: record.authHash }).catch(() => false)

  if (valid) {
    record.failedAttempts = 0
    record.lockedUntil = null
    await writeAuthStoreFile(store)
    return { ok: true }
  }

  record.failedAttempts += 1
  if (record.failedAttempts >= MAX_FAILED_ATTEMPTS) {
    const backoff = Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * 2 ** (record.failedAttempts - MAX_FAILED_ATTEMPTS))
    record.lockedUntil = new Date(Date.now() + backoff).toISOString()
  }
  await writeAuthStoreFile(store)
  return { ok: false, lockedUntil: record.lockedUntil ?? undefined }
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
