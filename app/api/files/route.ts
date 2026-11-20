import { NextRequest, NextResponse } from 'next/server'
import { getCache, setCache, invalidateCache } from '@/lib/fileCache'
import { invalidateManifestCache } from '@/lib/manifest'
import {
  buildFileTree,
  readFile,
  writeFile,
  setFileMtime,
  FileExistsError,
  FileNotFoundError,
  getUserDataDir,
  sanitizeErrorMessage,
} from '@/lib/fileSystem'
import { recycleFile } from '@/lib/recycle'
import { removeFromOrdering, initializeOrdering, prependToOrdering, readOrdering, PINNED_KEY } from '@/lib/orderStore'
import { removeRecentPath } from '@/lib/appState'
import { requireAuth } from '@/lib/apiAuth'
import { logAudit } from '@/lib/audit'
import { logApi, logError } from '@/lib/logger'
import { isEnvelope } from '@/lib/crypto/envelope'
import { readVault } from '@/lib/vaultStore'
import type {
  VaultEncryptedResponse,
  FileContent,
  FileTreeResponse,
  CreateFileRequest,
  CreateFileResponse,
  UpdateFileRequest,
  OkResponse,
  ErrorResponse,
} from '@/types/api'

/**
 * Returns a `409` response if this note write must be refused, else `null`.
 * Two cases, both a header check only — no content is read or decrypted — so
 * neither costs any zero-knowledge:
 *
 * - **Plaintext into a fully encrypted vault** (`enrollment.state === 'done'`,
 *   body isn't an envelope) → `vault-encrypted`. Stops a stale service worker,
 *   an old browser tab, or an outdated CLI silently dropping a plaintext note
 *   into an encrypted vault. A vault that is mid-conversion (`'running'`,
 *   either direction) accepts plaintext, which is also what lets "Disable
 *   encryption" write decrypted notes back.
 * - **An envelope when the account has no vault** → `no-vault`. See the comment
 *   inside.
 */
async function rejectedVaultWrite(
  filePath: string,
  content: string,
  baseDir: string,
): Promise<NextResponse<VaultEncryptedResponse | ErrorResponse> | null> {
  if (typeof filePath !== 'string' || !filePath.endsWith('.md')) return null
  const vault = await readVault(baseDir)

  if (isEnvelope(content)) {
    // The mirror image of the guard below. An envelope written when the account
    // has no vault can never be decrypted — the case that matters is a second
    // device that still has the vault unlocked in memory after "Disable
    // encryption" deleted it on another device: its next autosave would
    // otherwise orphan the note permanently. Refusing keeps the text in that
    // tab's editor, unsaved, instead.
    if (!vault) {
      return NextResponse.json(
        {
          error: 'no-vault',
          message:
            "This account's encryption was turned off on another device. Reload to continue — " +
            'your unsaved text is still in the editor.',
        },
        { status: 409 },
      )
    }
    return null
  }

  if (vault?.enrollment.state === 'done') {
    return NextResponse.json(
      {
        error: 'vault-encrypted',
        message:
          "This account's vault is encrypted, so notes must be encrypted by the client before upload. " +
          'Update the app or CLI to a version with vault support (check GET /api/version "features").',
      },
      { status: 409 },
    )
  }
  return null
}

/**
 * Retrieves a single file's content or the full file tree.
 *
 * @param request - Pass `?path=<relative>` to read one file — returns {@link FileContent};
 *   omit to get the cached directory tree — returns {@link FileTreeResponse}.
 *   Pass `?invalidate=1` to bust the cache before building the tree.
 * @returns {@link FileContent} or {@link FileTreeResponse}. Returns `500` on I/O errors.
 */
export async function GET(
  request: NextRequest,
): Promise<NextResponse<FileContent | FileTreeResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { searchParams } = new URL(request.url)
    const filePath = searchParams.get('path')

    if (filePath) {
      logApi('GET', `/api/files?path=${filePath}`, userEmail)
      const file = await readFile(filePath, userBaseDir)
      return NextResponse.json(file)
    }

    // Return file tree (cached per user)
    logApi('GET', '/api/files', userEmail)
    if (searchParams.get('invalidate') === '1') {
      invalidateCache(userEmail)
    }
    let cached = getCache(userEmail)
    if (!cached) {
      const tree = await buildFileTree(userBaseDir)
      await initializeOrdering(userBaseDir, tree)
      cached = { tree, builtAt: Date.now() }
      setCache(userEmail, cached)
    }

    const orderingFull = await readOrdering(userBaseDir)
    const rawPinned = orderingFull[PINNED_KEY]
    const pinned = Array.isArray(rawPinned)
      ? rawPinned.filter((p): p is string => typeof p === 'string')
      : []
    const ordering: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(orderingFull)) {
      if (k === PINNED_KEY) continue
      if (Array.isArray(v)) ordering[k] = v.filter((n): n is string => typeof n === 'string')
    }
    return NextResponse.json({ tree: cached.tree, cachedAt: cached.builtAt, pinned, ordering })
  } catch (err: unknown) {
    if (err instanceof FileNotFoundError) {
      logApi('GET', '/api/files', userEmail, 404, err.message)
      return NextResponse.json({ error: err.message }, { status: 404 })
    }
    logError('GET', '/api/files', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/**
 * Creates a new markdown file.
 *
 * If the file is a `.md` file and `content` does not begin with a YAML
 * frontmatter block (`---`), the server prepends:
 * ```
 * ---
 * date: <ISO-8601 timestamp>
 * source: web
 * ---
 * ```
 *
 * @param request - JSON body `{ path, content? }` — see {@link CreateFileRequest}.
 * @returns `{ ok, path, content }` — see {@link CreateFileResponse}. Content
 *   reflects any frontmatter injection. Returns `400` if path is missing,
 *   `409` if the file already exists, or `500` on I/O errors.
 */
export async function POST(
  request: NextRequest,
): Promise<NextResponse<CreateFileResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { path: filePath, content, placeAtTop } = await request.json()
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })

    logApi('POST', `/api/files`, userEmail)

    const rejected = await rejectedVaultWrite(filePath, content ?? '', userBaseDir)
    if (rejected) return rejected

    let fileContent = content ?? ''
    if (filePath.endsWith('.md') && !isEnvelope(fileContent)) {
      const now = new Date().toISOString()
      const metadata = `---\ndate: '${now}'\nsource: web\n---\n\n`
      if (!fileContent.startsWith('---')) {
        fileContent = metadata + fileContent
      }
    }

    await writeFile(filePath, fileContent, userBaseDir, false)
    // Opt-in (the app's "New note" sends it; the CLI and sync replays don't, so
    // a bulk upload doesn't rewrite the vault's order file by file).
    if (placeAtTop === true) {
      try {
        await prependToOrdering(userBaseDir, filePath)
      } catch {
        // Ordering is a nicety — never fail the creation over it.
      }
    }
    await logAudit(userBaseDir, 'create', filePath)
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)
    return NextResponse.json({ ok: true, path: filePath, content: fileContent })
  } catch (err: unknown) {
    if (err instanceof FileExistsError) {
      logApi('POST', `/api/files`, userEmail, 409, err.message)
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    logError('POST', '/api/files', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/**
 * Updates an existing file's content (upsert semantics).
 *
 * If the file is a `.md` file and `content` does not begin with a YAML
 * frontmatter block (`---`), the server prepends:
 * ```
 * ---
 * date: <ISO-8601 timestamp>
 * source: web
 * ---
 * ```
 *
 * @param request - JSON body `{ path, content? }` — see {@link UpdateFileRequest}.
 * @returns `{ ok: true }` — see {@link OkResponse}. Returns `400` if path is
 *   missing or `500` on I/O errors.
 */
export async function PUT(
  request: NextRequest,
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { path: filePath, content, mtime: clientMtime } = await request.json()
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })

    logApi('PUT', `/api/files`, userEmail)

    const rejected = await rejectedVaultWrite(filePath, content ?? '', userBaseDir)
    if (rejected) return rejected

    let fileContent = content ?? ''
    // An encrypted envelope is also frontmatter-shaped (see lib/crypto/envelope.ts),
    // so it would pass the `!startsWith('---')` check below by coincidence. Check
    // isEnvelope() explicitly rather than relying on that — a future refactor of
    // either shape must not silently corrupt a vault.
    if (filePath.endsWith('.md') && !isEnvelope(fileContent)) {
      // If content is empty or doesn't have frontmatter, add it
      if (!fileContent.startsWith('---')) {
        const now = new Date().toISOString()
        const metadata = `---\ndate: '${now}'\nsource: web\n---\n\n`
        fileContent = metadata + fileContent
      }
    }

    // writeFile returns the OS-assigned mtime after the write
    const serverMtime = await writeFile(filePath, fileContent, userBaseDir)
    // If the client supplied a mtime (offline push), stamp the file with it so
    // the filesystem reflects when the note was actually written, not when it
    // was pushed back.
    let responseMtime = serverMtime
    if (typeof clientMtime === 'number' && clientMtime > 0) {
      await setFileMtime(filePath, userBaseDir, clientMtime)
      responseMtime = clientMtime
    }
    await logAudit(userBaseDir, 'update', filePath)
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)
    return NextResponse.json({ ok: true, mtime: responseMtime })
  } catch (err: unknown) {
    logError('PUT', '/api/files', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/**
 * Deletes a file from disk.
 *
 * @param request - Query param `?path=<relative>` specifies the file to delete.
 * @returns `{ ok: true }` — see {@link OkResponse}. Returns `400` if path is
 *   missing or `500` on I/O errors.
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
    const filePath = searchParams.get('path')
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })

    logApi('DELETE', `/api/files?path=${filePath}`, userEmail)
    await recycleFile(filePath, userBaseDir)
    await logAudit(userBaseDir, 'delete', filePath)
    invalidateCache(userEmail)
    invalidateManifestCache(userEmail)

    try {
      await removeFromOrdering(userBaseDir, filePath)
    } catch { /* non-fatal */ }
    try {
      await removeRecentPath(userBaseDir, filePath)
    } catch { /* non-fatal */ }

    // Silently clean up .blog.json if this file was published
    try {
      const { unpublishFile } = await import('@/lib/blog')
      await unpublishFile(filePath, userBaseDir)
    } catch { /* ignore — file already deleted from disk */ }

    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    logError('DELETE', '/api/files', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
