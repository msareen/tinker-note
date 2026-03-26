import { NextRequest, NextResponse } from 'next/server'
import { markdownToHtml } from '@/lib/markdown'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'

export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    logApi('POST', '/api/render', userEmail)
    const { content } = await request.json()
    const html = await markdownToHtml(content ?? '')
    return NextResponse.json({ html })
  } catch (err: unknown) {
    logError('POST', '/api/render', userEmail, err)
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
