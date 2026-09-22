/**
 * Client-side access to the per-account "skip vault creation" flag, via
 * `GET/PUT /api/app-state/vault-skip` (backed by `lib/appState.ts`). Kept
 * separate from `lib/crypto/vaultFile.ts` since this is plain app state, not
 * vault key material — nothing here is opaque or security-sensitive.
 */

export async function fetchVaultSkip(): Promise<boolean> {
  const res = await fetch('/api/app-state/vault-skip', { cache: 'no-store' })
  if (!res.ok) return false
  const body = (await res.json()) as { vaultEncryptionSkipped?: boolean }
  return body.vaultEncryptionSkipped === true
}

export async function putVaultSkip(skipped: boolean): Promise<void> {
  await fetch('/api/app-state/vault-skip', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vaultEncryptionSkipped: skipped }),
  })
}
