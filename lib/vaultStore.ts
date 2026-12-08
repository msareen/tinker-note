import fs from 'fs/promises'
import path from 'path'
import type { VaultDeviceWrap, VaultFile, VaultKeyWrap } from '@/types/api'

/**
 * Server-side storage for `.vault.json` — the one file that records everything
 * the server is allowed to know about an encrypted vault: the KDF salt and
 * parameters, wrapped copies of the Vault Key, and the identity public key.
 *
 * This module never sees a Vault Password, a KEK, or a raw Vault Key — it
 * only round-trips whatever opaque wraps the client sends. See AGENTS.md's
 * zero-knowledge design notes for the key hierarchy this file is part of.
 */

const VAULT_FILE = '.vault.json'
const TOMBSTONE_FILE = '.vault-tombstone.json'

function vaultPath(baseDir: string): string {
  return path.join(baseDir, VAULT_FILE)
}

function tombstonePath(baseDir: string): string {
  return path.join(baseDir, TOMBSTONE_FILE)
}

/**
 * What the server remembers about a deleted vault: where its `rev` and `gen`
 * counters had got to. A vault created afterwards continues *above* both, so
 * nothing written for the old vault can be mistaken for the new one:
 *
 * - an old tab's `expectedRev` can never match the new vault's `rev`, and
 * - an envelope encrypted with the old key carries a `gen` below the new
 *   vault's, which `lib/vaultWriteGuard.ts` refuses as `stale-vault`.
 *
 * Without this, every vault starts at `rev: 1, gen: 1`, and a stale tab,
 * offline device or long-running `tinkernote mcp` still holding the old key
 * can write notes nobody can ever decrypt into the new one.
 */
export interface VaultTombstone {
  lastRev: number
  lastGen: number
  deletedAt: string
}

export async function readTombstone(baseDir: string): Promise<VaultTombstone | null> {
  try {
    const raw = await fs.readFile(tombstonePath(baseDir), 'utf-8')
    const t = JSON.parse(raw) as Partial<VaultTombstone>
    if (typeof t.lastRev !== 'number' || typeof t.lastGen !== 'number') return null
    return { lastRev: t.lastRev, lastGen: t.lastGen, deletedAt: String(t.deletedAt ?? '') }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (err instanceof SyntaxError) return null
    throw err
  }
}

/** The lowest `gen` a vault created now may use: one above the last deleted vault's. */
export async function minimumNewVaultGen(baseDir: string): Promise<number> {
  const t = await readTombstone(baseDir)
  return t ? t.lastGen + 1 : 1
}

async function writeJsonAtomic(target: string, data: unknown): Promise<void> {
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
    await fs.rename(tmp, target)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

/** Thrown by {@link updateVault} when an update targets a vault that doesn't exist (and `create` wasn't asked for). */
export class VaultMissingError extends Error {
  constructor() {
    super('no-vault')
    this.name = 'VaultMissingError'
  }
}

/** Thrown by {@link updateVault} when a new vault's `gen` doesn't continue above the deleted one's. */
export class VaultGenTooLowError extends Error {
  constructor(public readonly minGen: number) {
    super('gen-too-low')
    this.name = 'VaultGenTooLowError'
  }
}

/** Thrown by {@link updateVault} when `expectedRev` doesn't match what's on disk. */
export class VaultConflictError extends Error {
  constructor(public readonly current: VaultFile) {
    super('vault-conflict')
    this.name = 'VaultConflictError'
  }
}

/** Reads `.vault.json`, or `null` if the vault hasn't been created yet. */
export async function readVault(baseDir: string): Promise<VaultFile | null> {
  let raw: string
  try {
    raw = await fs.readFile(vaultPath(baseDir), 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  // A concurrent/interrupted write can momentarily leave the file empty.
  // Treat that the same as "not created yet" rather than throwing a 500.
  if (raw.trim() === '') return null
  return JSON.parse(raw) as VaultFile
}

/**
 * Writes `.vault.json`, enforcing compare-and-swap on `rev`.
 *
 * `expectedRev` must equal the `rev` currently on disk. On a mismatch this
 * throws {@link VaultConflictError} carrying the current record, so two
 * devices racing to add a wrap — or a password change racing a device
 * pairing — never silently lose one write. `.vault.json` is the one file in
 * this codebase where a lost update can lock someone out, unlike `.users.json`
 * and `.api-keys.json`, which tolerate it.
 *
 * **Creating is explicit.** With no vault on disk, the write is refused with
 * {@link VaultMissingError} unless `opts.create` is set (and `expectedRev` is
 * `0`). Otherwise a stale tab that still has a deleted vault cached would write
 * it straight back. A created vault continues above the last deleted one (see
 * {@link VaultTombstone}): its `rev` is set past the tombstone's, and its `gen`
 * must be above the tombstone's ({@link VaultGenTooLowError} otherwise — the
 * client picks `gen` because every note it encrypts is stamped with it).
 *
 * The write itself is atomic (unique temp file + rename), the same pattern
 * `lib/appState.ts` uses, so a reader never observes a half-written file.
 */
export async function updateVault(
  baseDir: string,
  next: Omit<VaultFile, 'rev'>,
  expectedRev: number,
  opts: { create?: boolean } = {},
): Promise<VaultFile> {
  const current = await readVault(baseDir)
  let nextRev: number
  if (current) {
    if (current.rev !== expectedRev) throw new VaultConflictError(current)
    nextRev = current.rev + 1
  } else {
    if (!opts.create) throw new VaultMissingError()
    if (expectedRev !== 0) throw new VaultMissingError()
    const tombstone = await readTombstone(baseDir)
    if (tombstone && next.gen <= tombstone.lastGen) throw new VaultGenTooLowError(tombstone.lastGen + 1)
    nextRev = (tombstone?.lastRev ?? 0) + 1
  }

  const record: VaultFile = { ...next, rev: nextRev }
  await fs.mkdir(baseDir, { recursive: true })
  await writeJsonAtomic(vaultPath(baseDir), record)
  return record
}

/**
 * Deletes `.vault.json`, enforcing compare-and-swap on `rev` like
 * {@link updateVault}. This is the last step of "Disable encryption": it
 * destroys every wrap of the Vault Key, so any envelope still on disk becomes
 * permanently unreadable. **The caller must have verified no ciphertext
 * remains** — the route does, via `lib/vaultScan.ts`.
 *
 * @throws {@link VaultConflictError} if `expectedRev` doesn't match what's on
 *   disk. Deleting a vault that doesn't exist is a no-op.
 */
export async function deleteVault(baseDir: string, expectedRev: number): Promise<void> {
  const current = await readVault(baseDir)
  if (!current) return
  if (current.rev !== expectedRev) throw new VaultConflictError(current)
  // Tombstone first: if the delete then fails, the vault simply still exists.
  // The other order could leave no vault and no record of where it ended.
  const previous = await readTombstone(baseDir)
  await writeJsonAtomic(tombstonePath(baseDir), {
    lastRev: Math.max(current.rev, previous?.lastRev ?? 0),
    lastGen: Math.max(current.gen, previous?.lastGen ?? 0),
    deletedAt: new Date().toISOString(),
  } satisfies VaultTombstone)
  await fs.rm(vaultPath(baseDir), { force: true })
}

// ---------------------------------------------------------------------------
// Structural validation
// ---------------------------------------------------------------------------
//
// Shared by GET/PUT /api/vault and POST /api/auth/register (which creates a
// vault as part of registering a password account) so both routes agree on
// exactly one definition of "well-formed enough to persist". This never
// inspects whether the crypto inside these fields is *correct* — it can't;
// it's opaque ciphertext — only that the shape is right. A malformed request
// must never partially overwrite `.vault.json`.

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0
}

function isKeyWrap(v: unknown): v is VaultKeyWrap {
  if (!v || typeof v !== 'object') return false
  const w = v as Record<string, unknown>
  return w.alg === 'AES-KW' && isNonEmptyString(w.ct)
}

function isDeviceWrap(v: unknown, kinds: readonly string[] = ['browser', 'api-key']): v is VaultDeviceWrap {
  if (!v || typeof v !== 'object') return false
  const w = v as Record<string, unknown>
  return (
    w.alg === 'X25519-HKDF-A256GCM' &&
    isNonEmptyString(w.pub) &&
    isNonEmptyString(w.epk) &&
    isNonEmptyString(w.iv) &&
    isNonEmptyString(w.ct) &&
    isNonEmptyString(w.label) &&
    typeof w.kind === 'string' &&
    kinds.includes(w.kind) &&
    isNonEmptyString(w.createdAt)
  )
}

export function validateVaultInput(body: unknown): { error: string } | { value: Omit<VaultFile, 'rev'> } {
  if (!body || typeof body !== 'object') return { error: 'body must be an object' }
  const v = body as Record<string, unknown>

  if (v.version !== 1) return { error: 'version must be 1' }
  if (typeof v.gen !== 'number' || !Number.isInteger(v.gen) || v.gen < 1) {
    return { error: 'gen must be a positive integer' }
  }
  if (v.kekSource !== 'separate-password' && v.kekSource !== 'login-password') {
    return { error: 'kekSource must be "separate-password" or "login-password"' }
  }

  const kdf = v.kdf as Record<string, unknown> | undefined
  if (
    !kdf ||
    kdf.alg !== 'argon2id' ||
    typeof kdf.m !== 'number' ||
    typeof kdf.t !== 'number' ||
    typeof kdf.p !== 'number' ||
    !isNonEmptyString(kdf.salt)
  ) {
    return { error: 'invalid kdf' }
  }

  const enrollment = v.enrollment as Record<string, unknown> | undefined
  if (!enrollment || (enrollment.state !== 'running' && enrollment.state !== 'done')) {
    return { error: 'invalid enrollment' }
  }
  if (
    enrollment.direction !== undefined &&
    enrollment.direction !== 'encrypting' &&
    enrollment.direction !== 'decrypting'
  ) {
    return { error: 'invalid enrollment.direction' }
  }

  const wraps = v.wraps as Record<string, unknown> | undefined
  if (!wraps || !isKeyWrap(wraps.password)) {
    return { error: 'invalid wraps.password' }
  }
  if (wraps.recovery !== undefined && !isKeyWrap(wraps.recovery)) {
    return { error: 'invalid wraps.recovery' }
  }
  if (!wraps.devices || typeof wraps.devices !== 'object' || Array.isArray(wraps.devices)) {
    return { error: 'wraps.devices must be an object' }
  }
  for (const [id, wrap] of Object.entries(wraps.devices as Record<string, unknown>)) {
    if (!isNonEmptyString(id) || !isDeviceWrap(wrap)) {
      return { error: `invalid wraps.devices[${id}]` }
    }
  }

  if (wraps.server !== undefined) {
    const server = wraps.server as Record<string, unknown>
    if (!isDeviceWrap(server, ['server']) || !isNonEmptyString(server.keyId)) {
      return { error: 'invalid wraps.server' }
    }
  }
  if (v.access !== undefined && v.access !== 'zero-knowledge' && v.access !== 'server-managed') {
    return { error: 'access must be "zero-knowledge" or "server-managed"' }
  }
  if (
    v.serverAccessRevokedAtGen !== undefined &&
    (typeof v.serverAccessRevokedAtGen !== 'number' || !Number.isInteger(v.serverAccessRevokedAtGen))
  ) {
    return { error: 'serverAccessRevokedAtGen must be an integer' }
  }
  // The two must agree: a server copy without the mode would be a key the user
  // never agreed to share, and the mode without a copy can't be honoured.
  if ((v.access === 'server-managed') !== (wraps.server !== undefined)) {
    return { error: 'access "server-managed" and wraps.server must be set together' }
  }

  const identity = v.identity as Record<string, unknown> | undefined
  const wrappedPriv = identity?.wrappedPriv as Record<string, unknown> | undefined
  if (
    !identity ||
    !isNonEmptyString(identity.x25519Pub) ||
    !wrappedPriv ||
    !isNonEmptyString(wrappedPriv.iv) ||
    !isNonEmptyString(wrappedPriv.ct)
  ) {
    return { error: 'invalid identity' }
  }

  return { value: body as Omit<VaultFile, 'rev'> }
}
