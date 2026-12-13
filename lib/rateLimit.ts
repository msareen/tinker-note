/**
 * Generic in-memory rate limiter — fixed-window, per-key.
 *
 * A module-level singleton (`Map`), same pattern as `lib/fileCache.ts`: no
 * database, doesn't survive a restart, bounded by the number of distinct
 * keys seen. That's an acceptable trade-off for a self-hosted, single-process
 * server — this is a soft anti-abuse layer, not a security boundary on its
 * own. The real protection against password guessing is Argon2id's cost;
 * this only slows down the *rate* at which an attacker can spend that cost.
 *
 * Used for the two things a password login introduces that this codebase
 * never needed before: per-IP throttling on `/api/auth/salt` and
 * `/api/auth/register` (this module), and per-account exponential lockout
 * on repeated failed logins (`lib/authStore.ts`, which tracks that
 * separately since it must survive a restart and needs backoff, not just a
 * fixed window).
 */

import { createHash } from 'node:crypto'

interface Bucket {
  count: number
  windowStart: number
  windowMs: number
}

const buckets = new Map<string, Bucket>()

/** The map never holds more than this many keys: a flood of distinct keys cannot grow it without bound. */
const MAX_BUCKETS = 10_000
/** Keys longer than this are hashed, so an attacker-chosen string cannot be stored whole. */
const MAX_KEY_LENGTH = 200

function boundedKey(key: string): string {
  return key.length <= MAX_KEY_LENGTH ? key : `h:${createHash('sha256').update(key).digest('hex')}`
}

function makeRoom(now: number): void {
  // Expired windows first; they carry no information any more.
  for (const [k, b] of buckets) if (now - b.windowStart >= b.windowMs) buckets.delete(k)
  // Still full: drop the oldest-inserted keys.
  for (const k of buckets.keys()) {
    if (buckets.size < MAX_BUCKETS) break
    buckets.delete(k)
  }
}

export interface RateLimitOptions {
  /** Requests allowed within the window. */
  maxAttempts: number
  windowMs: number
}

/**
 * Returns `true` if `key` is still within its allowance for this window
 * (and counts the call against it), `false` if the window's limit is
 * already spent.
 */
export function checkRateLimit(rawKey: string, opts: RateLimitOptions): boolean {
  const key = boundedKey(rawKey)
  const now = Date.now()
  const bucket = buckets.get(key)

  if (!bucket || now - bucket.windowStart >= opts.windowMs) {
    if (!bucket && buckets.size >= MAX_BUCKETS) makeRoom(now)
    buckets.set(key, { count: 1, windowStart: now, windowMs: opts.windowMs })
    return true
  }

  if (bucket.count >= opts.maxAttempts) return false

  bucket.count++
  return true
}

/** Clears a key's window early — e.g. after a successful login. */
export function resetRateLimit(key: string): void {
  buckets.delete(boundedKey(key))
}

/** Test-only: how many keys are currently tracked. */
export function _bucketCountForTests(): number {
  return buckets.size
}

/** Test-only: clears all buckets. */
export function _resetAllForTests(): void {
  buckets.clear()
}

export { getClientIp } from './clientIp'
