import { getSession } from '@/lib/auth'
import { bootstrapLocalUser, getUserByEmail, getUserDataDir } from '@/lib/fileSystem'
import { NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import type { ErrorResponse } from '@/types/api'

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

  const session = await getSession()
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    // Validate the user still exists in .users.json
    await getUserDataDir(session.user.email)
  } catch (err) {
    return NextResponse.json({ error: 'User vault does not exist' }, { status: 401 })
  }

  // Enforce approval state on every request so revoke takes effect immediately,
  // even for users with an existing JWT.
  const entry = await getUserByEmail(session.user.email)
  if (!entry || entry.approval !== 'approved') {
    return NextResponse.json({ error: 'Account is not approved' }, { status: 403 })
  }

  return session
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
