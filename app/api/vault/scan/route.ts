import { NextResponse } from 'next/server'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { scanVault } from '@/lib/vaultScan'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type { ErrorResponse, VaultScan } from '@/types/api'

/**
 * Counts the caller's notes, recycled notes and attachments by on-disk shape —
 * envelope or plaintext — using a header-only scan (see `lib/vaultScan.ts`).
 *
 * This is what makes encrypting or decrypting a vault **resumable without a
 * cursor**: "what still needs converting?" is answered by asking the disk, not
 * by trusting state a closed tab may have lost. The same scan backs the
 * server's own refusal to mark a vault `'done'` over plaintext, or to delete
 * one over ciphertext.
 *
 * @returns {@link VaultScan}.
 */
export async function GET(): Promise<NextResponse<VaultScan | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    logApi('GET', '/api/vault/scan', userEmail)
    return NextResponse.json(await scanVault(userBaseDir))
  } catch (err: unknown) {
    logError('GET', '/api/vault/scan', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
