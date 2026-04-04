import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { unpublishFile } from '@/lib/blog'
import type { OkResponse, ErrorResponse } from '@/types/api'

export async function POST(
  request: NextRequest,
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const { path: filePath } = await request.json()
    if (!filePath || typeof filePath !== 'string') {
      return NextResponse.json({ error: 'path required' }, { status: 400 })
    }

    const userBaseDir = await getUserDataDir(userEmail)
    await unpublishFile(filePath, userBaseDir)
    return NextResponse.json({ ok: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
