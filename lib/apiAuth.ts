import { getSession } from '@/lib/auth'
import { bootstrapLocalUser, getUserDataDir } from '@/lib/fileSystem'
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

  return session
}
