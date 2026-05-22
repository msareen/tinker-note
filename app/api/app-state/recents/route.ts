import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import {
  RECENTS_INPUT_LIMIT,
  isValidRecentPath,
  readAppState,
  setRecents,
} from '@/lib/appState'
import { logApi, logError } from '@/lib/logger'
import type { ErrorResponse } from '@/types/api'

interface RecentsResponse {
  recents: string[]
}

export async function GET(): Promise<NextResponse<RecentsResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    logApi('GET', '/api/app-state/recents', userEmail)
    const state = await readAppState(userBaseDir)
    return NextResponse.json({ recents: state.recents })
  } catch (err) {
    logError('GET', '/api/app-state/recents', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

export async function PUT(
  request: NextRequest,
): Promise<NextResponse<RecentsResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { recents } = await request.json()
    if (!Array.isArray(recents)) {
      return NextResponse.json({ error: 'recents must be an array' }, { status: 400 })
    }
    if (recents.length > RECENTS_INPUT_LIMIT) {
      return NextResponse.json({ error: 'too many recents' }, { status: 400 })
    }
    if (!recents.every((item) => typeof item === 'string')) {
      return NextResponse.json({ error: 'recents must be strings' }, { status: 400 })
    }
    if (!recents.every((item) => isValidRecentPath(item, userBaseDir!))) {
      return NextResponse.json({ error: 'recents contain invalid paths' }, { status: 400 })
    }

    logApi('PUT', '/api/app-state/recents', userEmail)
    const next = await setRecents(userBaseDir, recents)
    return NextResponse.json({ recents: next })
  } catch (err) {
    logError('PUT', '/api/app-state/recents', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
