import path from 'path'
import { NextRequest, NextResponse } from '@/lib/http'
import { getUserDataDir, resolveInternalPath, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readOrdering, writeOrdering, folderKey, PINNED_KEY } from '@/lib/orderStore'
import { invalidateCache } from '@/lib/fileCache'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type { OkResponse, ErrorResponse, OrderingResponse, UpdateOrderRequest, FolderOrder } from '@/types/api'

export async function GET(): Promise<NextResponse<OrderingResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const full = await readOrdering(userBaseDir)
    const ordering: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(full)) {
      if (k === PINNED_KEY) continue
      if (Array.isArray(v)) ordering[k] = v.filter((n): n is string => typeof n === 'string')
    }
    return NextResponse.json({ ordering })
  } catch (err: unknown) {
    logError('GET', '/api/order', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/** Returns an error message when the entry isn't a safe, in-vault folder order. */
function validateFolderOrder(entry: FolderOrder, userBaseDir: string): string | null {
  if (!entry || typeof entry !== 'object') return 'each order entry must be an object'
  const { folderPath, order } = entry
  if (typeof folderPath !== 'string') return 'folderPath must be a string'
  if (!Array.isArray(order) || !order.every((x) => typeof x === 'string')) {
    return 'order must be an array of strings'
  }
  for (const name of order) {
    if (name.includes('/') || name.includes('\\') || name.startsWith('.')) {
      return `Invalid entry in order: ${name}`
    }
  }
  if (folderPath !== '') {
    const resolved = resolveInternalPath(folderPath, userBaseDir)
    // resolveInternalPath already throws on traversal; this is a defense-in-depth
    // recheck, and it must use path.sep (not a hardcoded '/') or every non-root
    // folderPath 400s on Windows, where path.resolve() yields "C:\vault\Notes".
    if (!resolved.startsWith(userBaseDir + path.sep) && resolved !== userBaseDir) {
      return 'Invalid path'
    }
  }
  return null
}

export async function PUT(
  request: NextRequest,
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  // Remote MCP's reorder_note writes names only (no note content), so it is as
  // safe as the rename route it sits beside on the allowlist.
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const body = (await request.json()) as UpdateOrderRequest
    const entries: FolderOrder[] =
      'folders' in body && Array.isArray(body.folders)
        ? body.folders
        : [body as FolderOrder]

    if (entries.length === 0) {
      return NextResponse.json({ error: 'no folders to order' }, { status: 400 })
    }

    for (const entry of entries) {
      const error = validateFolderOrder(entry, userBaseDir)
      if (error) return NextResponse.json({ error }, { status: 400 })
    }

    logApi('PUT', '/api/order', userEmail)
    // One read-modify-write for the whole batch: writing app state per folder
    // would race with itself and rewrite the file N times.
    const ordering = await readOrdering(userBaseDir)
    for (const { folderPath, order } of entries) {
      ordering[folderKey(folderPath)] = order
    }
    await writeOrdering(userBaseDir, ordering)
    invalidateCache(userEmail)

    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    logError('PUT', '/api/order', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
