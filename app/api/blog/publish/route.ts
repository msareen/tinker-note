import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { publishFile } from '@/lib/blog'
import type { OkResponse, ErrorResponse } from '@/types/api'

export async function POST(
  request: NextRequest,
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    const { path: filePath, title, content } = await request.json()
    if (!filePath || typeof filePath !== 'string') {
      return NextResponse.json({ error: 'path required' }, { status: 400 })
    }
    if (typeof content !== 'string') {
      // The server never reads the vault file for this — the client already
      // has the plaintext open (it's what's rendered in the editor), and for
      // an encrypted vault that's the only copy the server could ever get.
      return NextResponse.json({ error: 'content required' }, { status: 400 })
    }

    userBaseDir = await getUserDataDir(userEmail)
    await publishFile(filePath, userBaseDir, typeof title === 'string' ? title : undefined, content)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
