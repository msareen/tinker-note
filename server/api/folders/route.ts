import { NextRequest, NextResponse } from '@/lib/http'
import { buildFolderTree, createFolder, deleteFolder, getUserDataDir, FolderNotEmptyError, sanitizeErrorMessage, assertUserPath } from '@/lib/fileSystem'
import { invalidPathResponse } from '@/lib/invalidPath'
import { invalidateCache } from '@/lib/fileCache'
import { invalidateManifestCache } from '@/lib/manifest'
import { requireAuth } from '@/lib/apiAuth'
import { logAudit } from '@/lib/audit'
import { prependToOrdering } from '@/lib/orderStore'
import { logApi, logDebug, logError } from '@/lib/logger'
import type { FolderTreeResponse, CreateFolderRequest, OkResponse, ErrorResponse } from '@/types/api'

/**
 * Returns the folder-only directory tree for the authenticated user.
 *
 * @returns `{ tree }` — see {@link FolderTreeResponse}. Returns `500` on error.
 */
export async function GET(): Promise<NextResponse<FolderTreeResponse | ErrorResponse>> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    logApi('GET', '/api/folders', userEmail)
    userBaseDir = await getUserDataDir(userEmail)
    const tree = await buildFolderTree(userBaseDir)
    return NextResponse.json({ tree })
  } catch (err: unknown) {
    logError('GET', '/api/folders', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/**
 * Creates a new folder.
 *
 * @param request - JSON body `{ path }` — see {@link CreateFolderRequest}.
 * @returns `{ ok: true }` — see {@link OkResponse}. Returns `400` if path is
 *   missing or `500` on I/O errors.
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
    const { path: folderPath, placeAtTop } = await request.json()
    if (!folderPath) return NextResponse.json({ error: 'path required' }, { status: 400 })

    assertUserPath(folderPath)
    logApi('POST', `/api/folders`, userEmail)
    await createFolder(folderPath, userBaseDir)
    // Opt-in, same as POST /api/files — a new folder lands at the top of the
    // folder it was made in rather than alphabetically somewhere below the fold.
    if (placeAtTop === true) {
      try {
        await prependToOrdering(userBaseDir, folderPath)
      } catch {
        // Ordering is a nicety — never fail the creation over it.
      }
    }
    await logAudit(userBaseDir, 'folder-create', folderPath)
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const invalid = await invalidPathResponse(err, userBaseDir, 'POST /api/folders', userEmail)
    if (invalid) return invalid
    logError('POST', '/api/folders', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/**
 * Deletes an empty folder.
 *
 * @param request - Query param `?path=<relative>` specifies the folder to delete.
 * @returns `{ ok: true }` — see {@link OkResponse}. Returns `400` if path is
 *   missing or `500` on I/O errors. Fails if the folder is not empty.
 */
export async function DELETE(
  request: NextRequest,
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { searchParams } = new URL(request.url)
    const folderPath = searchParams.get('path')
    if (!folderPath) return NextResponse.json({ error: 'path required' }, { status: 400 })

    assertUserPath(folderPath)
    logApi('DELETE', '/api/folders', userEmail)
    logDebug('DELETE', `/api/folders?path=${folderPath}`, userEmail)
    await deleteFolder(folderPath, userBaseDir)
    await logAudit(userBaseDir, 'folder-delete', folderPath)
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const invalid = await invalidPathResponse(err, userBaseDir, 'DELETE /api/folders', userEmail)
    if (invalid) return invalid
    if (err instanceof FolderNotEmptyError) {
      logApi('DELETE', '/api/folders', userEmail, 409, err.message)
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    logError('DELETE', '/api/folders', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
