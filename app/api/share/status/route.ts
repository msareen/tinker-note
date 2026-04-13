import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getBlogUserBaseDir } from '@/lib/blog'
import { readSharesJson } from '@/lib/shares'

export async function GET(): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth

  try {
    const baseDir = await getBlogUserBaseDir()
    const { shares } = await readSharesJson(baseDir)
    const sharedPaths = shares.map((s) => s.filePath)
    return NextResponse.json({ sharedPaths })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
