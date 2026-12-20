import { NextRequest, NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { logAudit } from '@/lib/audit'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { restoreEntry, RecycleConflictError, RecycleNotFoundError } from '@/lib/recycle'
import { invalidateCache } from '@/lib/fileCache'
import { invalidateManifestCache } from '@/lib/manifest'
import { logApi, logError } from '@/lib/logger'

export async function POST(request: NextRequest): Promise<NextResponse> {
  // Remote MCP may restore (`restore_deleted`): it only undoes a delete.
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!
  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { id, conflict } = await request.json()
    if (!id || typeof id !== 'string') {
      return NextResponse.json({ error: 'id required' }, { status: 400 })
    }
    const policy: 'fail' | 'rename' = conflict === 'fail' ? 'fail' : 'rename'
    logApi('POST', `/api/recycle/restore`, userEmail)
    const { restoredPath } = await restoreEntry(id, userBaseDir, policy)
    await logAudit(userBaseDir, 'restore', restoredPath)
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)
    return NextResponse.json({ ok: true, restoredPath })
  } catch (err) {
    if (err instanceof RecycleNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 })
    }
    if (err instanceof RecycleConflictError) {
      return NextResponse.json({ error: err.message, conflict: true, destPath: err.destPath }, { status: 409 })
    }
    logError('POST', '/api/recycle/restore', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
