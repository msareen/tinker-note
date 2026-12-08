import { decodeEnvelope, isEnvelope } from '@/lib/crypto/envelope'
import type { MediaEntry, VaultFile } from '@/types/api'

/**
 * Server-side checks that refuse a write which would leave a note or an
 * attachment in a form nobody can read. Every check looks at headers and
 * metadata only — no content is read or decrypted — so none of them costs any
 * zero-knowledge.
 *
 * Shared by `POST`/`PUT /api/files`, `PUT /api/recycle` and the media upload,
 * replace and re-key routes, so a note and an attachment are judged by the same
 * rules:
 *
 * | Write | Vault | Result |
 * |---|---|---|
 * | encrypted | none | `no-vault` — encryption was turned off on another device |
 * | encrypted, `gen` below `vault.gen` | any | `stale-vault` — written with a key that was replaced (rotation, or a vault deleted and created again) |
 * | plaintext | `enrollment.state === 'done'` | `vault-encrypted` |
 *
 * **Why `gen` is enough.** A key generation only ever goes up within a vault
 * (rotation), and a vault created after another was deleted starts above the
 * old one's last generation (`lib/vaultStore.ts`'s tombstone). So anything
 * encrypted with a key that is no longer current carries a `gen` below
 * `vault.gen`. Writes during a rotation carry `vault.gen + 1` and are accepted.
 */
export interface VaultWriteRefusal {
  status: 409
  body: { error: 'no-vault' | 'stale-vault' | 'vault-encrypted'; message: string; vaultGen?: number }
}

const NO_VAULT: VaultWriteRefusal = {
  status: 409,
  body: {
    error: 'no-vault',
    message:
      "This account's encryption was turned off on another device. Reload to continue — " +
      'your unsaved text is still in the editor.',
  },
}

function staleVault(vault: VaultFile): VaultWriteRefusal {
  return {
    status: 409,
    body: {
      error: 'stale-vault',
      message:
        "This was encrypted with a key that has since been replaced (the vault's key was rotated, or " +
        'encryption was turned off and on again on another device). Reload and unlock again — your unsaved ' +
        'text is still in the editor.',
      vaultGen: vault.gen,
    },
  }
}

const VAULT_ENCRYPTED: VaultWriteRefusal = {
  status: 409,
  body: {
    error: 'vault-encrypted',
    message:
      "This account's vault is encrypted, so notes must be encrypted by the client before upload. " +
      'Update the app or CLI to a version with vault support (check GET /api/version "features").',
  },
}

/** The `gen` an envelope claims, or `null` if its header can't be parsed (left to the client to report). */
function envelopeGen(content: string): number | null {
  try {
    return decodeEnvelope(content).header.gen
  } catch {
    return null
  }
}

/** Checks a note (or recycled note) body against the account's vault. `null` means the write may proceed. */
export function checkNoteWrite(content: string, vault: VaultFile | null): VaultWriteRefusal | null {
  if (isEnvelope(content)) {
    if (!vault) return NO_VAULT
    const gen = envelopeGen(content)
    if (gen !== null && gen < vault.gen) return staleVault(vault)
    return null
  }
  if (vault?.enrollment.state === 'done') return VAULT_ENCRYPTED
  return null
}

/**
 * Checks an attachment write. `encryption` is the metadata the client sent
 * (absent for a plaintext attachment).
 */
export function checkMediaWrite(
  encryption: MediaEntry['encryption'] | undefined,
  vault: VaultFile | null,
): VaultWriteRefusal | null {
  if (encryption) {
    if (!vault) return NO_VAULT
    if (encryption.gen < vault.gen) return staleVault(vault)
    return null
  }
  if (vault?.enrollment.state === 'done') return VAULT_ENCRYPTED
  return null
}
