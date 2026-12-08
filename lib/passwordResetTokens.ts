import crypto from 'node:crypto'
import fs from 'fs/promises'
import path from 'path'

/**
 * One-time password-reset tokens for the admin reset of a **server-managed**
 * vault (`scripts/reset-password.ts` → `/reset`). Stored in
 * `.password-resets.json` at the organizer root, keyed by lowercased email;
 * only a SHA-256 of the token is kept, so the file alone can't be used to
 * reset anyone.
 *
 * Kept apart from `.auth.json` on purpose: the admin script runs as a separate
 * process and can't take the server's in-process `.auth.json` lock, so it must
 * not write that file. Here the script only ever adds an entry and the server
 * only ever deletes one, each with an atomic rename.
 */

const FILE = '.password-resets.json'
export const RESET_TOKEN_TTL_MS = 24 * 60 * 60_000

interface ResetEntry {
  tokenHash: string
  expiresAt: string
}

type ResetStore = Record<string, ResetEntry>

function storePath(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR environment variable is not set')
  return path.join(path.resolve(dir), FILE)
}

async function readStore(): Promise<ResetStore> {
  try {
    const raw = await fs.readFile(storePath(), 'utf-8')
    return raw.trim() ? (JSON.parse(raw) as ResetStore) : {}
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    if (err instanceof SyntaxError) return {}
    throw err
  }
}

async function writeStore(store: ResetStore): Promise<void> {
  const target = storePath()
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await fs.writeFile(tmp, JSON.stringify(store, null, 2), { encoding: 'utf-8', mode: 0o600 })
    await fs.rename(tmp, target)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

function hash(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf-8').digest('hex')
}

/** Issues a new token for `email` (replacing any earlier one) and returns it — shown once, to the admin. */
export async function issueResetToken(email: string): Promise<{ token: string; expiresAt: string }> {
  const token = crypto.randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString()
  const store = await readStore()
  store[email.toLowerCase()] = { tokenHash: hash(token), expiresAt }
  await writeStore(store)
  return { token, expiresAt }
}

/** True when `token` is the live token for `email`. Doesn't use it up. */
export async function checkResetToken(email: string, token: string): Promise<boolean> {
  const entry = (await readStore())[email.toLowerCase()]
  if (!entry || typeof token !== 'string' || !token) return false
  if (Date.parse(entry.expiresAt) < Date.now()) return false
  const a = Buffer.from(entry.tokenHash, 'hex')
  const b = Buffer.from(hash(token), 'hex')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** Uses up the token: true only for the first caller with the right token. */
export async function consumeResetToken(email: string, token: string): Promise<boolean> {
  if (!(await checkResetToken(email, token))) return false
  const store = await readStore()
  delete store[email.toLowerCase()]
  await writeStore(store)
  return true
}
