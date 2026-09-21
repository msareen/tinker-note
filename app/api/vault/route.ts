import { NextRequest, NextResponse } from 'next/server'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readVault, updateVault, validateVaultInput, VaultConflictError } from '@/lib/vaultStore'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type {
  ErrorResponse,
  UpdateVaultRequest,
  UpdateVaultResponse,
  VaultConflictResponse,
  VaultFile,
} from '@/types/api'

/**
 * Reads the caller's `.vault.json` — the salt, KDF parameters, wrapped Vault
 * Key material and identity public key for an encrypted vault. Everything
 * here is opaque to the server; see `lib/vaultStore.ts`.
 *
 * @returns {@link VaultFile}. `404` if the vault hasn't been created yet.
 */
export async function GET(): Promise<NextResponse<VaultFile | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    logApi('GET', '/api/vault', userEmail)
    const vault = await readVault(userBaseDir)
    if (!vault) {
      return NextResponse.json({ error: 'No vault has been created for this account' }, { status: 404 })
    }
    return NextResponse.json(vault)
  } catch (err: unknown) {
    logError('GET', '/api/vault', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/**
 * Creates or updates `.vault.json`, enforcing compare-and-swap on `rev`.
 *
 * @param request - `{ vault, expectedRev }` — see {@link UpdateVaultRequest}.
 *   `expectedRev` must be `0` to create a vault for the first time.
 * @returns `{ ok, rev }` — see {@link UpdateVaultResponse}. `409` with the
 *   current record — see {@link VaultConflictResponse} — if `expectedRev` is
 *   stale (another device wrote first); `400` if the body is malformed.
 */
export async function PUT(
  request: NextRequest,
): Promise<NextResponse<UpdateVaultResponse | VaultConflictResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const body = (await request.json()) as Partial<UpdateVaultRequest>
    const { expectedRev } = body

    if (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 0) {
      return NextResponse.json({ error: 'expectedRev must be a non-negative integer' }, { status: 400 })
    }
    const validated = validateVaultInput(body.vault)
    if ('error' in validated) {
      return NextResponse.json({ error: validated.error }, { status: 400 })
    }

    logApi('PUT', '/api/vault', userEmail)
    const record = await updateVault(userBaseDir, validated.value, expectedRev)
    return NextResponse.json({ ok: true, rev: record.rev })
  } catch (err: unknown) {
    if (err instanceof VaultConflictError) {
      logApi('PUT', '/api/vault', userEmail, 409, err.message)
      return NextResponse.json({ error: 'vault-conflict', current: err.current }, { status: 409 })
    }
    logError('PUT', '/api/vault', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
