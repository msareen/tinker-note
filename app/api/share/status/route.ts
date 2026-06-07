import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readSharesJson } from '@/lib/shares'

export async function GET(): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth

  try {
    const baseDir = await getUserDataDir(auth.user!.email!)
    const { shares } = await readSharesJson(baseDir)
    const sharedPaths = shares.map((s) => s.filePath)
    return NextResponse.json({ sharedPaths })
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
