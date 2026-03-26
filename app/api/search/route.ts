import { NextRequest, NextResponse } from 'next/server'
import { searchFiles } from '@/lib/fileSystem'
import { requireAuth } from '@/lib/apiAuth'

export async function GET(request: NextRequest) {
  const denied = await requireAuth()
  if (denied) return denied

  try {
    const { searchParams } = new URL(request.url)
    const query = searchParams.get('q')
    if (!query || query.trim() === '') {
      return NextResponse.json({ results: [] })
    }
    const results = await searchFiles(query.trim())
    return NextResponse.json({ results })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
