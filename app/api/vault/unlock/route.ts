import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { logApi, logError } from '@/lib/logger'
import { logAudit } from '@/lib/audit'
import { checkRateLimit, getClientIp } from '@/lib/rateLimit'
import { readVault, updateVault, VaultConflictError } from '@/lib/vaultStore'
import { forgetServerUnlock, rewrapIfOutdated, ServerVaultError, unlockForUser } from '@/lib/serverVault'
import type { ErrorResponse, ServerUnlockResponse } from '@/types/api'

/**
 * Server unlock for a **server-managed** vault: opens the server's copy of the
 * Vault Key and returns it to the signed-in user (browser session, or an API
 * key — including a `remote-mcp` one, which is how the remote MCP service
 * decrypts). A zero-knowledge vault has no server copy and gets `403`.
 *
 * The key travels over the same TLS connection as everything else and is
 * marked `no-store`. Every call is rate-limited and written to the activity log
 * (`vault-unlock`, coalesced), so the user can see when the server handed it out.
 *
 * @returns {@link ServerUnlockResponse}; `404` without a vault; `403
 *   not-server-managed`; `503 server-key-not-configured` when the server lost
 *   its key (the user unlocks with their password instead); `429` rate limit.
 */
export async function POST(request: NextRequest): Promise<NextResponse<ServerUnlockResponse | ErrorResponse>> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!

  if (
    !checkRateLimit(`vault-unlock:user:${email}`, { maxAttempts: 120, windowMs: 60_000 }) ||
    !checkRateLimit(`vault-unlock:ip:${getClientIp(request)}`, { maxAttempts: 300, windowMs: 60_000 })
  ) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(email)
    logApi('POST', '/api/vault/unlock', email)
    const vault = await readVault(baseDir)
    if (!vault) return NextResponse.json({ error: 'No vault' }, { status: 404 })

    const { vk, gen } = unlockForUser(email, vault)
    try {
      // A copy made under a previous server key is re-made under the current
      // one while the key is in hand, so the old key can be retired.
      const fresh = rewrapIfOutdated(email, vault, vk)
      if (fresh) {
        const { rev: _rev, ...rest } = vault
        await updateVault(baseDir, { ...rest, wraps: { ...vault.wraps, server: fresh } }, vault.rev).catch((err) => {
          if (!(err instanceof VaultConflictError)) throw err
        })
        forgetServerUnlock(email)
      }
      await logAudit(baseDir, 'vault-unlock', '.vault.json')
      return NextResponse.json(
        { vk: vk.toString('base64url'), gen },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    } finally {
      vk.fill(0)
    }
  } catch (err) {
    if (err instanceof ServerVaultError) {
      const status = err.code === 'server-key-not-configured' ? 503 : 403
      logApi('POST', '/api/vault/unlock', email, status, err.code)
      return NextResponse.json({ error: err.code }, { status })
    }
    logError('POST', '/api/vault/unlock', email, err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
