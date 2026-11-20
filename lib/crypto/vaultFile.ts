/**
 * Client-side typed access to `.vault.json` via `GET/PUT /api/vault`
 * (`app/api/vault/route.ts`, backed by `lib/vaultStore.ts`).
 *
 * This module only moves opaque JSON around — no key material is derived,
 * inspected, or produced here. `lib/crypto/keyring.ts` is the layer that
 * knows what these fields mean.
 */

import type {
  ErrorResponse,
  UpdateVaultRequest,
  UpdateVaultResponse,
  VaultConflictResponse,
  VaultFile,
  VaultIncompleteResponse,
  VaultScan,
} from '@/types/api'

export class VaultApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message)
    this.name = 'VaultApiError'
  }
}

/** Thrown by {@link putVault} on a `409` — another device wrote first. */
export class VaultWriteConflictError extends Error {
  constructor(public readonly current: VaultFile) {
    super('vault-conflict')
    this.name = 'VaultWriteConflictError'
  }
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as Partial<ErrorResponse>
  return body.error ?? fallback
}

/** Fetches `.vault.json`, or `null` if no vault has been created for this account yet. */
export async function fetchVault(): Promise<VaultFile | null> {
  const res = await fetch('/api/vault', { cache: 'no-store' })
  if (res.status === 404) return null
  if (!res.ok) {
    throw new VaultApiError(await readErrorMessage(res, `GET /api/vault failed (${res.status})`), res.status)
  }
  return (await res.json()) as VaultFile
}

/**
 * Writes `.vault.json`, enforcing compare-and-swap on `expectedRev`.
 *
 * @throws {@link VaultWriteConflictError} on `409` — another device wrote
 *   since `expectedRev` was read. Its `current` field carries the fresher
 *   record, so a caller can retry against it (see {@link updateVaultWithRetry}).
 */
export async function putVault(vault: Omit<VaultFile, 'rev'>, expectedRev: number): Promise<VaultFile> {
  const res = await fetch('/api/vault', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vault, expectedRev } satisfies UpdateVaultRequest),
  })

  if (res.status === 409) {
    const body = (await res.json()) as VaultConflictResponse | VaultIncompleteResponse
    // Two different 409s: a stale `rev` (retryable against `current`), and
    // "you tried to mark this vault fully encrypted but plaintext notes remain"
    // (not retryable — the caller has more notes to convert).
    if (body.error === 'enrollment-incomplete') throw new VaultIncompleteError(body.scan)
    throw new VaultWriteConflictError((body as VaultConflictResponse).current)
  }
  if (!res.ok) {
    throw new VaultApiError(await readErrorMessage(res, `PUT /api/vault failed (${res.status})`), res.status)
  }

  const data = (await res.json()) as UpdateVaultResponse
  return { ...vault, rev: data.rev }
}

/**
 * Thrown when the server refuses a vault change because its own header-only
 * scan disagrees with the client: plaintext notes remain when marking the
 * vault `'done'`, or ciphertext remains when deleting it. Carries the counts.
 */
export class VaultIncompleteError extends Error {
  constructor(public readonly scan: VaultScan) {
    super('vault conversion is not complete')
    this.name = 'VaultIncompleteError'
  }
}

/**
 * What the server's header-only scan currently finds in this account's vault
 * (`GET /api/vault/scan`). The source of truth for "what still needs
 * converting" — conversion is resumable precisely because this is re-asked
 * rather than remembered.
 */
export async function fetchVaultScan(): Promise<VaultScan> {
  const res = await fetch('/api/vault/scan', { cache: 'no-store' })
  if (!res.ok) {
    throw new VaultApiError(await readErrorMessage(res, `GET /api/vault/scan failed (${res.status})`), res.status)
  }
  return (await res.json()) as VaultScan
}

/**
 * Deletes `.vault.json` — the last step of "Disable encryption". The server
 * refuses unless the vault is marked decrypting and its own scan finds no
 * ciphertext left, so this can't orphan an encrypted note.
 *
 * @throws {@link VaultIncompleteError} if envelopes remain.
 * @throws {@link VaultWriteConflictError} if `rev` is stale.
 */
export async function deleteVaultFile(rev: number): Promise<void> {
  const res = await fetch(`/api/vault?rev=${rev}`, { method: 'DELETE' })
  if (res.status === 409) {
    const body = (await res.json()) as VaultConflictResponse | VaultIncompleteResponse | ErrorResponse
    if (body.error === 'vault-not-empty') throw new VaultIncompleteError((body as VaultIncompleteResponse).scan)
    if (body.error === 'vault-conflict') throw new VaultWriteConflictError((body as VaultConflictResponse).current)
    throw new VaultApiError(body.error, 409)
  }
  if (!res.ok) {
    throw new VaultApiError(await readErrorMessage(res, `DELETE /api/vault failed (${res.status})`), res.status)
  }
}

/**
 * Read-modify-write against `.vault.json` with automatic conflict retry.
 *
 * `mutate` receives the current record (`null` if no vault exists yet) and
 * returns the next full record. On a `409` — two devices adding a wrap
 * concurrently, say — it's re-invoked against the fresher record from the
 * conflict response, up to `maxRetries` times, so a caller changing one small
 * piece of the vault (one device wrap, one password rewrap) never has to
 * hand-roll optimistic-concurrency retry logic itself.
 *
 * Not used for vault *creation* — there, a `409` means something has already
 * raced to create the vault first, which the caller should see as an error
 * rather than have silently retried and merged.
 */
export async function updateVaultWithRetry(
  mutate: (current: VaultFile | null) => Omit<VaultFile, 'rev'>,
  maxRetries = 3,
): Promise<VaultFile> {
  let current = await fetchVault()
  for (let attempt = 0; ; attempt++) {
    const expectedRev = current?.rev ?? 0
    try {
      return await putVault(mutate(current), expectedRev)
    } catch (err) {
      if (err instanceof VaultWriteConflictError && attempt < maxRetries) {
        current = err.current
        continue
      }
      throw err
    }
  }
}
