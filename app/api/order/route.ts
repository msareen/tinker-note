import { NextRequest, NextResponse } from 'next/server'
import { getUserDataDir, resolveSafePath, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readOrdering, writeOrdering, folderKey, PINNED_KEY } from '@/lib/orderStore'
import { invalidateCache } from '@/lib/fileCache'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type { OkResponse, ErrorResponse, OrderingResponse, UpdateOrderRequest } from '@/types/api'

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

export async function PUT(
  request: NextRequest,
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { folderPath, order } = (await request.json()) as UpdateOrderRequest

    if (typeof folderPath !== 'string') {
      return NextResponse.json({ error: 'folderPath must be a string' }, { status: 400 })
    }
    if (!Array.isArray(order) || !order.every((x) => typeof x === 'string')) {
      return NextResponse.json({ error: 'order must be an array of strings' }, { status: 400 })
    }
    for (const name of order) {
      if (name.includes('/') || name.includes('\\') || name.startsWith('.')) {
        return NextResponse.json({ error: `Invalid entry in order: ${name}` }, { status: 400 })
      }
    }

    if (folderPath !== '') {
      const resolved = resolveSafePath(folderPath, userBaseDir)
      if (!resolved.startsWith(userBaseDir + '/') && resolved !== userBaseDir) {
        return NextResponse.json({ error: 'Invalid path' }, { status: 400 })
      }
    }

    logApi('PUT', '/api/order', userEmail)
    const ordering = await readOrdering(userBaseDir)
    ordering[folderKey(folderPath)] = order
    await writeOrdering(userBaseDir, ordering)
    invalidateCache(userEmail)

    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    logError('PUT', '/api/order', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
