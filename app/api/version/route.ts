import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import pkg from '@/package.json'

/**
 * Reports the running server's version.
 *
 * Exists so a client can say which server it is talking to — `tinkernote
 * whoami` prints it next to its own version. The CLI and the app are versioned
 * independently (the CLI is published to npm, the app is self-hosted), so this
 * is the only place the two numbers meet.
 *
 * Authenticated: the version is not interesting to an anonymous caller, and
 * keeping it behind auth avoids advertising the deployment's version publicly.
 * It is also the cheapest authenticated endpoint there is, which makes it a
 * better credential probe than `GET /api/files` (that one builds the tree).
 *
 * @returns `{ version }` — the app's `package.json` version.
 */
export async function GET(): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth

  return NextResponse.json({ version: pkg.version })
}
