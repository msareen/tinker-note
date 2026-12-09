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

interface Bucket {
  count: number
  windowStart: number
}

const buckets = new Map<string, Bucket>()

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
export function checkRateLimit(key: string, opts: RateLimitOptions): boolean {
  const now = Date.now()
  const bucket = buckets.get(key)

  if (!bucket || now - bucket.windowStart >= opts.windowMs) {
    buckets.set(key, { count: 1, windowStart: now })
    return true
  }

  if (bucket.count >= opts.maxAttempts) return false

  bucket.count++
  return true
}

/** Clears a key's window early — e.g. after a successful login. */
export function resetRateLimit(key: string): void {
  buckets.delete(key)
}

/** Test-only: clears all buckets. */
export function _resetAllForTests(): void {
  buckets.clear()
}

/**
 * Best-effort client IP for rate-limit keying, from the standard reverse-
 * proxy header. Not a security-grade identity check (trivially spoofable by
 * a direct caller when nothing in front of the server sets it) — it only needs
 * to be good enough to slow down a single attacker's request rate, which is
 * all this module claims to do (see its module doc).
 */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')
  const first = forwarded?.split(',')[0]?.trim()
  return first || 'unknown'
}
