import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readAppState, setVaultEncryptionSkipped } from '@/lib/appState'
import { logApi, logError } from '@/lib/logger'
import type { ErrorResponse } from '@/types/api'

interface VaultSkipResponse {
  vaultEncryptionSkipped: boolean
}

export async function GET(): Promise<NextResponse<VaultSkipResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    logApi('GET', '/api/app-state/vault-skip', userEmail)
    const state = await readAppState(userBaseDir)
    return NextResponse.json({ vaultEncryptionSkipped: state.vaultEncryptionSkipped })
  } catch (err) {
    logError('GET', '/api/app-state/vault-skip', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

export async function PUT(
  request: NextRequest,
): Promise<NextResponse<VaultSkipResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { vaultEncryptionSkipped } = await request.json()
    if (typeof vaultEncryptionSkipped !== 'boolean') {
      return NextResponse.json({ error: 'vaultEncryptionSkipped must be a boolean' }, { status: 400 })
    }

    logApi('PUT', '/api/app-state/vault-skip', userEmail)
    const next = await setVaultEncryptionSkipped(userBaseDir, vaultEncryptionSkipped)
    return NextResponse.json({ vaultEncryptionSkipped: next })
  } catch (err) {
    logError('PUT', '/api/app-state/vault-skip', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
