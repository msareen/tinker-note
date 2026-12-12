import { NextRequest, NextResponse } from '@/lib/http'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import {
  deleteVault,
  minimumNewVaultGen,
  readVault,
  updateVault,
  validateVaultInput,
  VaultConflictError,
  VaultGenTooLowError,
  VaultMissingError,
} from '@/lib/vaultStore'
import { scanVault } from '@/lib/vaultScan'
import { logAudit } from '@/lib/audit'
import { forgetServerUnlock, isServerKeyConfigured, ServerVaultError, verifyServerCopy } from '@/lib/serverVault'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type {
  ErrorResponse,
  OkResponse,
  UpdateVaultRequest,
  UpdateVaultResponse,
  VaultConflictResponse,
  VaultFile,
  VaultIncompleteResponse,
} from '@/types/api'

/**
 * Reads the caller's `.vault.json` — the salt, KDF parameters, wrapped Vault
 * Key material and identity public key for an encrypted vault. Everything
 * here is opaque to the server; see `lib/vaultStore.ts`.
 *
 * @returns {@link VaultFile}. `404` if the vault hasn't been created yet, with
 *   `minGen`: the `gen` a vault created now must start at (above any deleted
 *   vault's — see `lib/vaultStore.ts`'s tombstone).
 */
export async function GET(): Promise<NextResponse<VaultFile | ErrorResponse>> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    logApi('GET', '/api/vault', userEmail)
    const vault = await readVault(userBaseDir)
    if (!vault) {
      return NextResponse.json(
        { error: 'No vault has been created for this account', minGen: await minimumNewVaultGen(userBaseDir) },
        { status: 404 },
      )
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
 * @param request - `{ vault, expectedRev, create? }` — see {@link UpdateVaultRequest}.
 *   Creating a vault needs `create: true` and `expectedRev: 0`; without
 *   `create`, a write to a missing vault is `409 no-vault`, so a stale tab can
 *   never re-create a deleted vault from its cache. A new vault's `gen` must be
 *   above any deleted vault's (`409 gen-too-low` with `minGen`).
 * @returns `{ ok, rev }` — see {@link UpdateVaultResponse}. `409` with the
 *   current record — see {@link VaultConflictResponse} — if `expectedRev` is
 *   stale (another device wrote first), or `enrollment-incomplete` plus a scan
 *   if `enrollment.state` is being moved to `'done'` while plaintext notes
 *   remain; `400` if the body is malformed.
 */
export async function PUT(
  request: NextRequest,
): Promise<NextResponse<UpdateVaultResponse | VaultConflictResponse | VaultIncompleteResponse | ErrorResponse>> {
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

    // A vault may only be recorded as fully encrypted if it is. The client
    // walks the notes itself, but "done" is what makes the server start
    // rejecting plaintext writes — so a buggy, interrupted, or stale client
    // must not be able to claim it over a partial run. Attachments are not
    // counted: they are best-effort and reported to the user separately.
    const current = await readVault(userBaseDir)
    if (current?.enrollment.state === 'running' && validated.value.enrollment.state === 'done') {
      const scan = await scanVault(userBaseDir)
      if (scan.plaintextNotes > 0 || scan.plaintextRecycle > 0 || scan.plaintextPluginData > 0) {
        return NextResponse.json({ error: 'enrollment-incomplete', scan }, { status: 409 })
      }
    }

    // Server-managed: the copy handed to the server must open for *this* user
    // and hold the vault's real key (it must decrypt the vault identity), or
    // the server would accept a mode it can't honour. Only checked when the
    // copy (or the identity it must decrypt) is new or changed: an update that
    // carries the existing copy unchanged — trusting a device, linking an API
    // key — must keep working even if this server's key has since been removed
    // or rotated past the copy's kid.
    const serverCopyUnchanged =
      current?.access === 'server-managed' &&
      JSON.stringify(current.wraps.server) === JSON.stringify(validated.value.wraps.server) &&
      JSON.stringify(current.identity) === JSON.stringify(validated.value.identity)
    if (validated.value.access === 'server-managed' && !serverCopyUnchanged) {
      if (!isServerKeyConfigured()) {
        return NextResponse.json({ error: 'server-key-not-configured' }, { status: 400 })
      }
      try {
        verifyServerCopy(userEmail, validated.value)
      } catch (err) {
        if (err instanceof ServerVaultError) {
          return NextResponse.json({ error: `invalid server copy: ${err.code}` }, { status: 400 })
        }
        throw err
      }
    }

    const record = await updateVault(userBaseDir, validated.value, expectedRev, { create: body.create === true })
    forgetServerUnlock(userEmail)
    const before = current?.access ?? 'zero-knowledge'
    const after = record.access ?? 'zero-knowledge'
    if (current && before !== after) await logAudit(userBaseDir, 'vault-access-change', after)
    return NextResponse.json({ ok: true, rev: record.rev })
  } catch (err: unknown) {
    if (err instanceof VaultConflictError) {
      logApi('PUT', '/api/vault', userEmail, 409, err.message)
      return NextResponse.json({ error: 'vault-conflict', current: err.current }, { status: 409 })
    }
    if (err instanceof VaultMissingError) {
      // An update to a vault that no longer exists — almost always a tab that
      // still has a vault cached after it was deleted on another device. Never
      // re-create it from that cache.
      logApi('PUT', '/api/vault', userEmail, 409, err.message)
      return NextResponse.json(
        { error: 'no-vault', message: 'There is no vault to update — it was removed on another device. Reload.' },
        { status: 409 },
      )
    }
    if (err instanceof VaultGenTooLowError) {
      logApi('PUT', '/api/vault', userEmail, 409, err.message)
      return NextResponse.json({ error: 'gen-too-low', minGen: err.minGen }, { status: 409 })
    }
    logError('PUT', '/api/vault', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/**
 * Deletes `.vault.json` — the final step of "Disable encryption".
 *
 * This destroys every wrap of the Vault Key, so it is refused unless it can't
 * orphan anything: the vault must already be marked as decrypting
 * (`enrollment.state === 'running'`, `direction === 'decrypting'`, set by the
 * client first so plaintext writes were being accepted), and a header-only
 * scan must find **no** envelope left in notes, the recycle bin, or
 * attachments. `expectedRev` is compare-and-swap, as for `PUT`.
 *
 * Not available for a `login-password` account: its login derives from the
 * vault's KDF salt (`POST /api/auth/salt`), so removing the vault would make
 * the account impossible to sign in to.
 *
 * @param request - `?rev=<n>` — the `rev` the client last read.
 * @returns `{ ok: true }`; `404` if there is no vault; `409` with
 *   `vault-conflict` on a stale `rev`, `vault-not-empty` plus the scan if
 *   ciphertext remains, or `not-disabling` if the vault was never switched to
 *   decrypting; `400` for a missing `rev` or a `login-password` account.
 */
export async function DELETE(
  request: NextRequest,
): Promise<NextResponse<OkResponse | VaultConflictResponse | VaultIncompleteResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const rev = Number(new URL(request.url).searchParams.get('rev'))
    if (!Number.isInteger(rev) || rev < 0) {
      return NextResponse.json({ error: 'rev must be a non-negative integer' }, { status: 400 })
    }

    logApi('DELETE', '/api/vault', userEmail)
    const current = await readVault(userBaseDir)
    if (!current) return NextResponse.json({ error: 'No vault to delete' }, { status: 404 })
    if (current.rev !== rev) {
      return NextResponse.json({ error: 'vault-conflict', current }, { status: 409 })
    }
    if (current.kekSource === 'login-password') {
      return NextResponse.json(
        { error: 'Encryption cannot be disabled for an email/password account — its login depends on the vault.' },
        { status: 400 },
      )
    }
    if (current.enrollment.state !== 'running' || current.enrollment.direction !== 'decrypting') {
      return NextResponse.json({ error: 'not-disabling' }, { status: 409 })
    }

    const scan = await scanVault(userBaseDir)
    if (scan.envelopeNotes > 0 || scan.envelopeRecycle > 0 || scan.encryptedMedia > 0 || scan.envelopePluginData > 0) {
      return NextResponse.json({ error: 'vault-not-empty', scan }, { status: 409 })
    }

    await deleteVault(userBaseDir, rev)
    forgetServerUnlock(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    if (err instanceof VaultConflictError) {
      return NextResponse.json({ error: 'vault-conflict', current: err.current }, { status: 409 })
    }
    logError('DELETE', '/api/vault', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
