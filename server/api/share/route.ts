import { NextRequest, NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, assertUserPath } from '@/lib/fileSystem'
import { invalidPathResponse } from '@/lib/invalidPath'
import { MAX_PUBLIC_MARKDOWN_CHARS } from '@/lib/markdown'
import { createShare, revokeShare, findShareByPath } from '@/lib/shares'
import { publicShareUrl } from '@/lib/appUrl'

/**
 * POST /api/share  { path, title, content }
 * Creates (or returns existing) share token for the given file, and always
 * (re)writes the `.shared/` plaintext copy from `content` — the server never
 * reads the live vault file, which is ciphertext for an encrypted vault. See
 * lib/shares.ts#createShare.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth

  const { path: filePath, title, content } = (await request.json()) as {
    path?: string
    title?: string
    content?: string
  }
  if (!filePath) {
    return NextResponse.json({ error: 'path is required' }, { status: 400 })
  }
  if (typeof content !== 'string') {
    return NextResponse.json({ error: 'content is required' }, { status: 400 })
  }
  if (content.length > MAX_PUBLIC_MARKDOWN_CHARS) {
    return NextResponse.json({ error: 'Note is too large to share (1 MB limit)' }, { status: 413 })
  }

  const baseDir = await getUserDataDir(auth.user!.email!)
  try {
    assertUserPath(filePath)
  } catch (err) {
    const invalid = await invalidPathResponse(err, baseDir, 'POST /api/share', auth.user!.email!)
    if (invalid) return invalid
    throw err
  }
  const entry = await createShare(filePath, title ?? filePath, baseDir, content)
  return NextResponse.json({ token: entry.token, url: publicShareUrl(request, entry.token) })
}

/**
 * DELETE /api/share?path=…
 * Revokes the share for the given file path.
 */
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth

  const filePath = request.nextUrl.searchParams.get('path')
  if (!filePath) {
    return NextResponse.json({ error: 'path is required' }, { status: 400 })
  }

  const baseDir = await getUserDataDir(auth.user!.email!)
  try {
    assertUserPath(filePath)
  } catch (err) {
    const invalid = await invalidPathResponse(err, baseDir, 'DELETE /api/share', auth.user!.email!)
    if (invalid) return invalid
    throw err
  }
  const existing = await findShareByPath(filePath, baseDir)
  if (existing) {
    await revokeShare(existing.token, baseDir)
  }
  return NextResponse.json({ ok: true })
}

/**
 * GET /api/share?path=…
 * Returns the share token for the given file path, or null if not shared.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth

  const filePath = request.nextUrl.searchParams.get('path')
  if (!filePath) {
    return NextResponse.json({ error: 'path is required' }, { status: 400 })
  }

  const baseDir = await getUserDataDir(auth.user!.email!)
  try {
    assertUserPath(filePath)
  } catch (err) {
    const invalid = await invalidPathResponse(err, baseDir, 'GET /api/share', auth.user!.email!)
    if (invalid) return invalid
    throw err
  }
  const existing = await findShareByPath(filePath, baseDir)
  return NextResponse.json({ token: existing?.token ?? null, ...(existing ? { url: publicShareUrl(request, existing.token) } : {}) })
}
