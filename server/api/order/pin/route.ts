import { NextRequest, NextResponse } from '@/lib/http'
import { getUserDataDir, resolveUserPath, sanitizeErrorMessage } from '@/lib/fileSystem'
import { invalidPathResponse } from '@/lib/invalidPath'
import { setPinned } from '@/lib/orderStore'
import { invalidateCache } from '@/lib/fileCache'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type { ErrorResponse, PinRequest, PinResponse } from '@/types/api'

export async function PUT(
  request: NextRequest,
): Promise<NextResponse<PinResponse | ErrorResponse>> {
  // Remote MCP's pin_note writes a path into the sidebar state only (no note
  // content), like reorder_note's PUT /api/order beside it on the allowlist.
  const auth = await requireAuth({ allowRemoteMcp: true })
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

    // A client-chosen path: no hidden segments, no escaping the vault.
    resolveUserPath(itemPath, userBaseDir)

    logApi('PUT', '/api/order/pin', userEmail)
    const next = await setPinned(userBaseDir, itemPath, pinned)
    invalidateCache(userEmail)

    return NextResponse.json({ ok: true, pinned: next })
  } catch (err: unknown) {
    const invalid = await invalidPathResponse(err, userBaseDir, 'PUT /api/order/pin', userEmail)
    if (invalid) return invalid
    logError('PUT', '/api/order/pin', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
