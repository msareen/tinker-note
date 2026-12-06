import { toBase64Url, type Bytes } from '@/lib/crypto/primitives'
import { trustThisDeviceWithPassword } from '@/lib/crypto/keyring'
import { updateVaultWithRetry } from '@/lib/crypto/vaultFile'
import type { VaultDeviceWrap, VaultFile } from '@/types/api'

/**
 * Gives an API key access to an encrypted vault: wraps the Vault Key to the
 * key's X25519 public key and stores that wrap in `.vault.json` as a device
 * (`kind: 'api-key'`). Runs entirely in the browser; the server never has the
 * Vault Key to wrap with. Used by Settings → API Keys (which generated the
 * X25519 pair itself) and by `/cli-auth` (where the CLI generated it and only
 * the public half is here).
 *
 * The Vault Key is re-derived from `password` rather than taken from an
 * unlocked session: minting new vault access must re-prove the password (see
 * `trustThisDeviceWithPassword`). Throws `WrongPasswordError` on a bad password.
 */
export async function linkApiKeyToVault(opts: {
  password: string
  vault: VaultFile
  keyId: string
  label: string
  createdAt: string
  x25519PublicKey: Bytes
}): Promise<VaultFile> {
  const wrap = await trustThisDeviceWithPassword(opts.password, opts.vault, opts.x25519PublicKey)
  const deviceWrap: VaultDeviceWrap = {
    alg: 'X25519-HKDF-A256GCM',
    pub: toBase64Url(opts.x25519PublicKey),
    epk: wrap.epk,
    iv: wrap.iv,
    ct: wrap.ct,
    label: opts.label,
    kind: 'api-key',
    keyId: opts.keyId,
    createdAt: opts.createdAt,
  }
  return updateVaultWithRetry((current) => {
    if (!current) throw new Error('Vault disappeared while linking the key')
    return {
      ...current,
      wraps: { ...current.wraps, devices: { ...current.wraps.devices, [opts.keyId]: deviceWrap } },
    }
  })
}
