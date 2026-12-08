import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit, getClientIp } from '@/lib/rateLimit'
import { isServerKeyConfigured, serverPublicKeyFor } from '@/lib/serverVault'
import type { ErrorResponse, ServerKeyResponse } from '@/types/api'

/**
 * The server public key for an email, **before** the account exists — what
 * registration wraps the new Vault Key to when the user picks a server-managed
 * vault at sign-up (a new account has no session to call
 * `GET /api/vault/server-key` with).
 *
 * Unauthenticated by necessity, like `POST /api/auth/salt`, and safe: the key
 * is derived the same way for every email, registered or not, so the answer
 * says nothing about whether an account exists. It's a public key — useless
 * without the server's seed.
 *
 * @returns {@link ServerKeyResponse}; `404 server-key-not-configured` when the
 *   server can't manage vaults (registration then offers end-to-end only).
 */
export async function POST(request: NextRequest): Promise<NextResponse<ServerKeyResponse | ErrorResponse>> {
  if (!checkRateLimit(`server-key:ip:${getClientIp(request)}`, { maxAttempts: 30, windowMs: 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }
  if (!isServerKeyConfigured()) {
    return NextResponse.json({ error: 'server-key-not-configured' }, { status: 404 })
  }
  const body = (await request.json().catch(() => ({}))) as { email?: unknown }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email) return NextResponse.json({ error: 'email required' }, { status: 400 })
  return NextResponse.json(serverPublicKeyFor(email))
}
