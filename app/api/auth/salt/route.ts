import { createHmac } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getUserDataDir } from '@/lib/fileSystem'
import { readVault } from '@/lib/vaultStore'
import { checkRateLimit, getClientIp } from '@/lib/rateLimit'
import { DEFAULT_ARGON2_PARAMS } from '@/lib/crypto/primitives'
import { logApi } from '@/lib/logger'
import type { AuthSaltRequest, AuthSaltResponse, ErrorResponse } from '@/types/api'

/**
 * Returns the Argon2id salt and parameters a password login should derive
 * `MK` with — unauthenticated by design (the client needs this *before* it
 * can prove anything to the server). See `proxy.ts`'s comment: this route
 * is reachable because `/api/auth/*` is excluded from the middleware
 * entirely, not because of a special-case whitelist.
 *
 * @param request - `{ email }` — see {@link AuthSaltRequest}.
 * @returns {@link AuthSaltResponse} (`{ alg, m, t, p, salt }`). Always `200`:
 *   an email with no vault (unknown, Google-only, or a signup that never
 *   finished) gets a deterministic decoy rather than a `404`, so it costs an
 *   attacker exactly as much to probe a nonexistent account as a real one.
 */
export async function POST(request: NextRequest): Promise<NextResponse<AuthSaltResponse | ErrorResponse>> {
  const ip = getClientIp(request)
  if (!checkRateLimit(`salt:ip:${ip}`, { maxAttempts: 30, windowMs: 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  const body = (await request.json().catch(() => ({}))) as Partial<AuthSaltRequest>
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email) {
    return NextResponse.json({ error: 'email required' }, { status: 400 })
  }

  logApi('POST', '/api/auth/salt', email)

  const real = await lookupRealSalt(email)
  const { salt, kdf } = real ?? decoyFor(email)
  return NextResponse.json({ alg: 'argon2id', salt, ...kdf })
}

async function lookupRealSalt(email: string): Promise<{ salt: string; kdf: typeof DEFAULT_ARGON2_PARAMS } | null> {
  try {
    const baseDir = await getUserDataDir(email)
    const vault = await readVault(baseDir)
    if (!vault) return null
    // Real salt is returned regardless of approval state — hiding it for a
    // pending/rejected account would itself be a distinguishable signal from
    // "this email has never registered", which is exactly the oracle this
    // route exists to avoid. Approval is enforced at actual sign-in, not here.
    return { salt: vault.kdf.salt, kdf: { m: vault.kdf.m, t: vault.kdf.t, p: vault.kdf.p } }
  } catch {
    return null
  }
}

/**
 * Deterministic per-email decoy, so the same nonexistent/ineligible email
 * always gets the same salt (a real client retrying wouldn't see anything
 * suspicious) without the server storing anything for it. Keyed off
 * `NEXTAUTH_SECRET` — already a server secret this app holds, so this adds
 * no new configuration.
 */
function decoyFor(email: string): { salt: string; kdf: typeof DEFAULT_ARGON2_PARAMS } {
  // NEXTAUTH_SECRET is already required by this app's own setup wizard and
  // by NextAuth's session encryption — reused here rather than adding a
  // second secret to configure. No fallback: an unset secret should fail
  // loudly, the same as it would for session handling elsewhere.
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET environment variable is not set')
  const digest = createHmac('sha256', secret).update(email).digest()
  const salt = digest.subarray(0, 16).toString('base64url')
  return { salt, kdf: DEFAULT_ARGON2_PARAMS }
}
