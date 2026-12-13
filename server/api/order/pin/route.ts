import path from 'path'
import { NextRequest, NextResponse } from '@/lib/http'
import { getUserDataDir, resolveInternalPath, sanitizeErrorMessage } from '@/lib/fileSystem'
import { setPinned } from '@/lib/orderStore'
import { invalidateCache } from '@/lib/fileCache'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type { ErrorResponse, PinRequest, PinResponse } from '@/types/api'

export async function PUT(
  request: NextRequest,
): Promise<NextResponse<PinResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { path: itemPath, pinned } = (await request.json()) as PinRequest

    if (typeof itemPath !== 'string' || itemPath === '') {
      return NextResponse.json({ error: 'path must be a non-empty string' }, { status: 400 })
    }
    if (typeof pinned !== 'boolean') {
      return NextResponse.json({ error: 'pinned must be a boolean' }, { status: 400 })
    }

    const resolved = resolveInternalPath(itemPath, userBaseDir)
    // Defense-in-depth recheck on top of resolveInternalPath's own guard; must use
    // path.sep, not a hardcoded '/', or every non-root path 400s on Windows.
    if (!resolved.startsWith(userBaseDir + path.sep) && resolved !== userBaseDir) {
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 })
    }

    logApi('PUT', '/api/order/pin', userEmail)
    const next = await setPinned(userBaseDir, itemPath, pinned)
    invalidateCache(userEmail)

    return NextResponse.json({ ok: true, pinned: next })
  } catch (err: unknown) {
    logError('PUT', '/api/order/pin', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
