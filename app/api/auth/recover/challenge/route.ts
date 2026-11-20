import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit, getClientIp } from '@/lib/rateLimit'
import { issueChallenge, issueDecoyChallenge, loadEligibleAccount } from '@/lib/recoverChallenge'
import { logApi } from '@/lib/logger'
import type { AuthRecoverChallengeRequest, AuthRecoverChallengeResponse, ErrorResponse } from '@/types/api'

/**
 * Step one of resetting a login-password account's credential with its
 * recovery key: returns a stateless challenge plus the public vault material
 * the client needs to answer it. Unauthenticated by necessity — the caller is
 * someone who forgot their password and has no session. `/api/auth/*` is
 * already excluded from `proxy.ts`, so no whitelisting is needed.
 *
 * Always `200` with the same shape: an email that is unknown, has no vault, or
 * isn't a login-password account gets a deterministic decoy, so probing a
 * nonexistent account costs the same as a real one (same reason as
 * `POST /api/auth/salt`).
 *
 * @param request - `{ email }` — see {@link AuthRecoverChallengeRequest}.
 */
export async function POST(
  request: NextRequest,
): Promise<NextResponse<AuthRecoverChallengeResponse | ErrorResponse>> {
  const ip = getClientIp(request)
  if (!checkRateLimit(`recover:ip:${ip}`, { maxAttempts: 10, windowMs: 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  const body = (await request.json().catch(() => ({}))) as Partial<AuthRecoverChallengeRequest>
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email) return NextResponse.json({ error: 'email required' }, { status: 400 })

  logApi('POST', '/api/auth/recover/challenge', email)

  const account = await loadEligibleAccount(email)
  return NextResponse.json(account ? issueChallenge(email, account.vault) : issueDecoyChallenge(email))
}
