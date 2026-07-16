import { getSession } from '@/lib/auth'
import { bootstrapLocalUser, ensureUserVaultDir, getUserByEmail, getUserDataDir } from '@/lib/fileSystem'
import { verifyBearerAssertion } from '@/lib/apiKeyAuth'
import { headers } from 'next/headers'
import { NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import type { ErrorResponse } from '@/types/api'

/** Shared approval/vault gate used by both the cookie and bearer auth paths. */
async function approvedSessionForEmail(
  email: string
): Promise<Session | NextResponse<ErrorResponse>> {
  try {
    await getUserDataDir(email)
  } catch {
    return NextResponse.json({ error: 'User vault does not exist' }, { status: 401 })
  }

  const entry = await getUserByEmail(email)
  if (!entry || entry.approval !== 'approved') {
    return NextResponse.json({ error: 'Account is not approved' }, { status: 403 })
  }

  // Self-heal vaults for users approved before approval provisioned the
  // folder on disk. Cached, so this is a no-op after the first request.
  await ensureUserVaultDir(email)

  return { user: { email, name: entry.name }, expires: '' } as Session
}

if (process.env.AUTH_DISABLED === 'true') {
  console.warn(
    '\n[tinker-note] WARNING: AUTH_DISABLED=true — authentication is OFF.' +
    ' Never expose this server on a public network.\n'
  )
}

export async function requireAuth(): Promise<Session | NextResponse<ErrorResponse>> {
  if (process.env.AUTH_DISABLED === 'true') {
    const { email, name } = await bootstrapLocalUser()
    return { user: { email, name }, expires: '' } as Session
  }

  // Programmatic CLI access: an RS256 bearer assertion signed with the user's
  // API key. Verified here (not in the edge middleware, which lacks RSA crypto).
  const authHeader = (await headers()).get('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    const verified = await verifyBearerAssertion(authHeader)
    if (!verified) {
      return NextResponse.json({ error: 'Invalid API key' }, { status: 401 })
    }
    // Reuse the same approval/vault gate so revoked users lose CLI access too.
    return approvedSessionForEmail(verified.email)
  }

  const session = await getSession()
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Enforce vault existence + approval state on every request so revoke takes
  // effect immediately, even for users with an existing JWT.
  return approvedSessionForEmail(session.user.email)
}

export async function requireAdmin(): Promise<Session | NextResponse<ErrorResponse>> {
  const result = await requireAuth()
  if (result instanceof NextResponse) return result

  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase()
  const callerEmail = result.user?.email?.toLowerCase()

  if (!adminEmail || !callerEmail || callerEmail !== adminEmail) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  return result
}
