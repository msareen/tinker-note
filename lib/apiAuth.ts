import { getSession } from '@/lib/auth'
import { NextResponse } from 'next/server'
import type { Session } from 'next-auth'
import type { ErrorResponse } from '@/types/api'

export async function requireAuth(): Promise<Session | NextResponse<ErrorResponse>> {
  const session = await getSession()
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return session
}
