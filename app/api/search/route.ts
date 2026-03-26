import { NextRequest, NextResponse } from 'next/server'
import { searchFiles, getUserDataDir } from '@/lib/fileSystem'
import { requireAuth } from '@/lib/apiAuth'

export async function GET(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    const { searchParams } = new URL(request.url)
    const query = searchParams.get('q')
    if (!query || query.trim() === '') {
      return NextResponse.json({ results: [] })
    }
    const results = await searchFiles(query.trim(), userBaseDir)
    return NextResponse.json({ results })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
