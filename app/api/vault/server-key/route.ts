import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { logApi } from '@/lib/logger'
import { isServerKeyConfigured, serverPublicKeyFor } from '@/lib/serverVault'
import type { ErrorResponse, ServerKeyResponse } from '@/types/api'

/**
 * This user's server public key — what the browser wraps the Vault Key to when
 * the user switches the vault to server-managed (`lib/serverVault.ts`). Derived
 * per user from the server's master seed, so it differs between accounts.
 *
 * @returns {@link ServerKeyResponse}; `404 server-key-not-configured` when the
 *   server has no `SERVER_VAULT_KEY` (server-managed mode is then unavailable).
 */
export async function GET(): Promise<NextResponse<ServerKeyResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  logApi('GET', '/api/vault/server-key', email)
  if (!isServerKeyConfigured()) {
    return NextResponse.json({ error: 'server-key-not-configured' }, { status: 404 })
  }
  return NextResponse.json(serverPublicKeyFor(email))
}
