import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { unpublishFile } from '@/lib/blog'
import type { OkResponse, ErrorResponse } from '@/types/api'

export async function POST(
  request: NextRequest,
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    const { path: filePath } = await request.json()
    if (!filePath || typeof filePath !== 'string') {
      return NextResponse.json({ error: 'path required' }, { status: 400 })
    }

    userBaseDir = await getUserDataDir(userEmail)
    await unpublishFile(filePath, userBaseDir)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
