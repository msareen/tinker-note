import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { rebuildBlog } from '@/lib/blog'
import type { OkResponse, ErrorResponse } from '@/types/api'

export async function POST(): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    await rebuildBlog(userBaseDir)
    return NextResponse.json({ ok: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
