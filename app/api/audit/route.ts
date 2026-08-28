import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readAudit, auditRetentionDays } from '@/lib/audit'
import { logApi, logError } from '@/lib/logger'

/**
 * Returns the caller's own activity log — what was created, changed, deleted,
 * renamed or restored inside the retention window, and which credential did
 * it (browser session vs. API key).
 *
 * @param request - Optional `?limit=<n>` to cap the number of entries returned.
 * @returns `{ entries, retentionDays }`, newest first.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    logApi('GET', '/api/audit', userEmail)

    const raw = request.nextUrl.searchParams.get('limit')
    const parsed = raw ? Number(raw) : NaN
    const limit = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined

    const entries = await readAudit(userBaseDir, limit)
    return NextResponse.json({ entries, retentionDays: auditRetentionDays() })
  } catch (err) {
    logError('GET', '/api/audit', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
