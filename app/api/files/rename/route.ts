import { NextRequest, NextResponse } from 'next/server'
import { renameFile, getUserDataDir, sanitizeErrorMessage, FileExistsError } from '@/lib/fileSystem'
import { invalidateCache } from '@/lib/fileCache'
import { renameInOrdering } from '@/lib/orderStore'
import { renameRecentPath } from '@/lib/appState'
import { invalidateManifestCache } from '@/lib/manifest'
import { requireAuth } from '@/lib/apiAuth'
import { logAudit } from '@/lib/audit'
import { logApi, logError } from '@/lib/logger'
import type { RenameFileRequest, OkResponse, ErrorResponse } from '@/types/api'

/**
 * Renames or moves a file/folder.
 *
 * @param request - JSON body `{ oldPath, newPath }` — see {@link RenameFileRequest}.
 * @returns `{ ok: true }` — see {@link OkResponse}. Returns `400` if either
 *   path is missing or `500` on I/O errors.
 */
export async function POST(
  request: NextRequest,
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { oldPath, newPath } = await request.json()
    if (!oldPath || !newPath) {
      return NextResponse.json({ error: 'oldPath and newPath required' }, { status: 400 })
    }

    logApi('POST', `/api/files/rename?old=${oldPath}&new=${newPath}`, userEmail)
    await renameFile(oldPath, newPath, userBaseDir)
    await logAudit(userBaseDir, 'rename', oldPath, newPath)
    try {
      await renameInOrdering(userBaseDir, oldPath, newPath)
    } catch { /* non-fatal */ }
    try {
      await renameRecentPath(userBaseDir, oldPath, newPath)
    } catch { /* non-fatal */ }
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)

    try {
      const { readBlogJson, writeBlogJson } = await import('@/lib/blog')
      const blogJson = await readBlogJson(userBaseDir!)
      const idx = blogJson.entries.findIndex((e) => e.page_path === oldPath)
      if (idx !== -1) {
        blogJson.entries[idx].page_path = newPath
        await writeBlogJson(userBaseDir!, blogJson)
      }
    } catch { /* file not published — ignore */ }

    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    if (err instanceof FileExistsError) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    logError('POST', '/api/files/rename', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
