import { NextRequest, NextResponse } from 'next/server'
import { buildFolderTree, createFolder, deleteFolder, getUserDataDir, FolderNotEmptyError, sanitizeErrorMessage } from '@/lib/fileSystem'
import { invalidateCache } from '@/lib/fileCache'
import { invalidateManifestCache } from '@/lib/manifest'
import { requireAuth } from '@/lib/apiAuth'
import { logAudit } from '@/lib/audit'
import { logApi, logError } from '@/lib/logger'
import type { FolderTreeResponse, CreateFolderRequest, OkResponse, ErrorResponse } from '@/types/api'

/**
 * Returns the folder-only directory tree for the authenticated user.
 *
 * @returns `{ tree }` — see {@link FolderTreeResponse}. Returns `500` on error.
 */
export async function GET(): Promise<NextResponse<FolderTreeResponse | ErrorResponse>> {
  const auth = await requireAuth()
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
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { path: folderPath } = await request.json()
    if (!folderPath) return NextResponse.json({ error: 'path required' }, { status: 400 })

    logApi('POST', `/api/folders`, userEmail)
    await createFolder(folderPath, userBaseDir)
    await logAudit(userBaseDir, 'folder-create', folderPath)
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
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
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { searchParams } = new URL(request.url)
    const folderPath = searchParams.get('path')
    if (!folderPath) return NextResponse.json({ error: 'path required' }, { status: 400 })

    logApi('DELETE', `/api/folders?path=${folderPath}`, userEmail)
    await deleteFolder(folderPath, userBaseDir)
    await logAudit(userBaseDir, 'folder-delete', folderPath)
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    if (err instanceof FolderNotEmptyError) {
      logApi('DELETE', '/api/folders', userEmail, 409, err.message)
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    logError('DELETE', '/api/folders', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
