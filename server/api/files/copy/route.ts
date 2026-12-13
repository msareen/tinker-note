import { NextRequest, NextResponse } from '@/lib/http'
import {
  copyFile,
  copyFolder,
  findAvailableName,
  getUserDataDir,
  sanitizeErrorMessage,
  assertUserPath,
} from '@/lib/fileSystem'
import { invalidPathResponse } from '@/lib/invalidPath'
import { invalidateCache } from '@/lib/fileCache'
import { invalidateManifestCache } from '@/lib/manifest'
import { requireAuth } from '@/lib/apiAuth'
import { logAudit } from '@/lib/audit'
import { logApi, logDebug, logError } from '@/lib/logger'
import type { CopyFilesRequest, CopyFilesResponse, ErrorResponse } from '@/types/api'

/**
 * Duplicates one or more files/folders into a destination folder.
 *
 * @param request - JSON body `{ items, destFolder }` — see {@link CopyFilesRequest}.
 * @returns `{ ok: true, copied, failed? }` — see {@link CopyFilesResponse}. Items
 *   are processed sequentially (name-collision resolution must not race); a
 *   per-item failure (e.g. folder copied into its own descendant) is recorded
 *   in `failed` rather than aborting the rest of the batch. Returns `400` if
 *   `items`/`destFolder` are missing, or `500` on unexpected I/O errors.
 */
export async function POST(
  request: NextRequest,
): Promise<NextResponse<CopyFilesResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { items, destFolder }: CopyFilesRequest = await request.json()
    if (!Array.isArray(items) || items.length === 0 || typeof destFolder !== 'string') {
      return NextResponse.json({ error: 'items and destFolder required' }, { status: 400 })
    }

    assertUserPath(destFolder)
    for (const item of items) assertUserPath(item?.path)

    logApi('POST', '/api/files/copy', userEmail)
    logDebug('POST', `/api/files/copy?dest=${destFolder}`, userEmail)

    const copied: { oldPath: string; newPath: string }[] = []
    const failed: { path: string; error: string }[] = []

    for (const item of items) {
      try {
        if (item.type === 'folder' && (destFolder === item.path || destFolder.startsWith(item.path + '/'))) {
          throw new Error('Cannot copy a folder into itself or a descendant')
        }
        const name = item.path.includes('/') ? item.path.split('/').pop()! : item.path
        const freeName = await findAvailableName(destFolder, name, userBaseDir, item.type === 'folder')
        const newPath = destFolder ? `${destFolder}/${freeName}` : freeName

        if (item.type === 'folder') {
          await copyFolder(item.path, newPath, userBaseDir)
        } else {
          await copyFile(item.path, newPath, userBaseDir)
        }
        copied.push({ oldPath: item.path, newPath })
        await logAudit(userBaseDir, 'copy', item.path, newPath)
      } catch (e) {
        failed.push({ path: item.path, error: e instanceof Error ? e.message : 'Copy failed' })
      }
    }

    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)

    return NextResponse.json({ ok: true, copied, failed: failed.length ? failed : undefined })
  } catch (err: unknown) {
    const invalid = await invalidPathResponse(err, userBaseDir, 'POST /api/files/copy', userEmail)
    if (invalid) return invalid
    logError('POST', '/api/files/copy', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
