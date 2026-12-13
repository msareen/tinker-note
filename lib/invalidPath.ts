import { NextResponse } from '@/lib/http'
import { InvalidPathError } from '@/lib/fileSystem'
import { logAudit } from '@/lib/audit'
import { logApi } from '@/lib/logger'
import type { ErrorResponse } from '@/types/api'

/**
 * Maps an {@link InvalidPathError} (a client-chosen path that names a hidden
 * file, escapes the vault, or is malformed) to `400 invalid-path`, and records
 * the attempt in the user's activity log — the path only, never any content.
 * Returns `null` for any other error so a route's `catch` can carry on.
 */
export async function invalidPathResponse(
  err: unknown,
  baseDir: string | undefined,
  route: string,
  userEmail?: string,
): Promise<NextResponse<ErrorResponse> | null> {
  if (!(err instanceof InvalidPathError)) return null
  logApi('REJECT', route, userEmail, 400, `invalid-path (${err.reason})`)
  if (baseDir) {
    // The log is for the owner to read: cap what an attacker can make us write.
    const shown = (typeof err.attempted === 'string' ? err.attempted : String(err.attempted)).slice(0, 200)
    await logAudit(baseDir, 'rejected-path', shown)
  }
  return NextResponse.json({ error: 'invalid-path' }, { status: 400 })
}
