import { NextResponse } from '@/lib/http'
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
 * @returns `{ version, features }` — the app's `package.json` version, and a
 *   list of server-side capability flags. `features` is what this server
 *   *supports* (`'e2ee-v1'`, plus `'server-hono'` — the Vite + Hono server the desktop app is built against; both always present — the vault
 *   routes and envelope handling ship unconditionally), not whether any
 *   particular account has actually created a vault; a CLI hitting
 *   `409 vault-encrypted` from `GET /api/search` or `PUT /api/files` can
 *   check this to tell "your CLI predates vault support" apart from "this
 *   account's vault is simply locked/nonexistent".
 */
const SERVER_FEATURES = ['e2ee-v1', 'server-hono'] as const

export async function GET(): Promise<NextResponse> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth

  return NextResponse.json({ version: pkg.version, features: SERVER_FEATURES })
}
