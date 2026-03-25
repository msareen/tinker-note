import { NextRequest, NextResponse } from 'next/server'
import { markdownToHtml } from '@/lib/markdown'

export async function POST(request: NextRequest) {
  try {
    const { content } = await request.json()
    const html = await markdownToHtml(content ?? '')
    return NextResponse.json({ html })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
