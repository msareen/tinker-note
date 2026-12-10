import { create } from 'zustand'
import { getSession } from '@/lib/authClient'
import * as keyring from '@/lib/crypto/keyring'
import { LoginRecoveryError, loginRecoveryMessage, runLoginRecovery } from '@/lib/crypto/loginRecovery'
import { fetchServerKey, fetchServerUnlock, fetchVault, fetchVaultState, putVault, updateVaultWithRetry } from '@/lib/crypto/vaultFile'
import { fetchVaultSkip, putVaultSkip } from '@/lib/vaultSkip'
import { forgetDeviceIdentity, getDeviceIdentity, getOrCreateDeviceIdentity } from '@/lib/crypto/device'
import { fromBase64Url, toBase64Url, type Bytes } from '@/lib/crypto/primitives'
import type { VaultDeviceWrap, VaultFile } from '@/types/api'

/**
 * UI-facing vault status. This is state *about* the Vault Key, never the key
 * itself — the key lives only in `lib/crypto/keyring.ts`'s module-level
 * singleton, precisely so it's outside anything Zustand devtools could
 * serialize or a re-render could hand a stale reference to.
 *
 * - `checking`   — initial `GET /api/vault` in flight.
 * - `no-vault`   — this account has never created a vault; offer the
 *                  creation wizard.
 * - `locked`     — a vault exists but this session hasn't unlocked it yet.
 *                  A fresh page load lands here only when this browser has no
 *                  trusted-device wrap for it — `checkVault()` attempts a
 *                  silent `lib/crypto/device.ts` unlock first (see below).
 * - `unlocking`  — a password/recovery-key attempt is in flight.
 * - `unlocked`   — the keyring holds a usable Vault Key.
 * - `error`      — the initial vault check itself failed (network/server
 *                  error, not "wrong password"). Deliberately distinct from
 *                  `locked`: there is no `vault` record to unlock against,
 *                  so offering the unlock form here would be a dead end, and
 *                  it must never be confused with `no-vault` — a fetch
 *                  failure must not casually offer to create a second vault.
 */
export type VaultStatus = 'checking' | 'no-vault' | 'locked' | 'unlocking' | 'unlocked' | 'error'

/**
 * A reveal/notice that must be shown before `UnlockGate` is allowed to render
 * `children`, even once `status` is already `'unlocked'`.
 *
 * This exists to close a real race: `createVault`/`recoverAndSetPassword`
 * adopt the Vault Key into the keyring (flipping `status` to `'unlocked'` via
 * the `keyring.subscribe` mirror below) *before* the calling component gets a
 * chance to show its own "here's your recovery key" screen — often with a
 * network round-trip (`putVault`/`updateVaultWithRetry`) still in between.
 * `UnlockGate` re-renders reactively on every `status` change, so without
 * this gate it would switch straight to `children` and unmount the reveal
 * component before its local state ever painted. `PendingNotice` moves that
 * gating into the store, where it survives the unmount that would otherwise
 * lose it.
 */
export type PendingNotice = { kind: 'recovery-key'; recoveryKey: string } | { kind: 'recovery-done' }

interface VaultStore {
  status: VaultStatus
  vault: VaultFile | null
  /**
   * True once this account has explicitly declined vault creation (persisted
   * server-side per-account, not per-browser — see `lib/appState.ts`). Only
   * meaningful while `vault === null`; `UnlockGate` renders `children`
   * without a gate in that combination instead of forcing `CreateVaultForm`.
   */
  vaultSkipped: boolean
  /** Last unlock/creation error, if any. Cleared on the next attempt. */
  error: string | null
  pendingNotice: PendingNotice | null

  /** Fetches `.vault.json` (and the skip flag) and sets the initial status. Call once on app mount. */
  checkVault: () => Promise<void>
  /** Creates a brand-new vault and persists it. Sets `pendingNotice` to the recovery-key reveal. */
  createVault: (password: string) => Promise<void>
  /**
   * Records that this account declined the vault-creation prompt, so it
   * doesn't re-appear on this or another device. Only valid while
   * `vault === null` — a caller that already has a vault has nothing to skip.
   */
  skipVaultCreation: () => Promise<void>
  /**
   * Reverses `skipVaultCreation` — used by Settings' "Enable encryption" for
   * a user who changes their mind. Clearing the flag makes `UnlockGate` show
   * `CreateVaultForm` again instead of `children`.
   */
  resetVaultSkip: () => Promise<void>
  /** Dismisses `pendingNotice`, letting `UnlockGate` proceed to `children` if `status` is `'unlocked'`. */
  dismissPendingNotice: () => void
  unlock: (password: string) => Promise<void>
  /** Unlocks with `password`, then wraps the Vault Key to this browser's device identity in one step. */
  unlockAndTrustDevice: (password: string) => Promise<void>
  unlockWithRecovery: (recoveryKey: string) => Promise<void>
  /**
   * Recovery is never a way to keep using the old password — this unwraps VK
   * from `recoveryKey` and immediately rewraps it under `newPassword` in one
   * atomic step. For a `login-password` account this also resets the login
   * credential, via `POST /api/auth/recover` — see the implementation comment.
   */
  recoverAndSetPassword: (recoveryKey: string, newPassword: string) => Promise<void>
  /**
   * Removes `deviceId`'s wrap from `.vault.json` — it can never unwrap the
   * Vault Key again after this. If `deviceId` is *this* browser's own device
   * identity, also forgets the local IndexedDB key and locks the session:
   * per the design, revoking a device does not rotate VK (a device that
   * already extracted it keeps what it has), so this only removes future
   * access, not past exposure.
   */
  revokeDevice: (deviceId: string) => Promise<void>
  /**
   * The receiving side of manual device pairing (`components/vault/UnlockGate.tsx#PairingOfferPanel`
   * is the offering side). `password` re-proves ownership the same way
   * `unlockAndTrustDevice` does — wrapping the Vault Key to *any* device's
   * public key, this browser's own or a pasted-in peer's, needs the same raw
   * VK bytes only a fresh password derivation can produce.
   */
  addDeviceByCode: (password: string, deviceId: string, devicePublicKey: Bytes, label: string) => Promise<void>
  lock: () => void
  /**
   * Switches the vault to server-managed: re-proves the password, wraps the
   * same Vault Key to this user's server key and stores it with
   * `access: 'server-managed'`. Nothing is re-encrypted, so it's instant.
   */
  enableServerManaged: (password: string) => Promise<void>
  /**
   * Removes the server's copy and returns the vault to zero-knowledge. The
   * caller must follow with a key rotation: the server has seen the current
   * key, so only a new one restores zero-knowledge.
   */
  disableServerManaged: () => Promise<void>
  /**
   * Local cleanup after "Disable encryption" has deleted `.vault.json`: this
   * device no longer has a vault, so drop the session key and the trusted-device
   * identity, and mark the account as having declined a vault so `UnlockGate`
   * doesn't immediately offer to create a new one. Settings' "Enable encryption"
   * clears that flag again.
   */
  finishDisable: () => Promise<void>
  clearError: () => void
}

function deviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Unknown device'
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown OS'
  return `${browser} on ${os}`
}

export const useVaultStore = create<VaultStore>((set, get) => ({
  status: 'checking',
  vault: null,
  vaultSkipped: false,
  error: null,
  pendingNotice: null,

  dismissPendingNotice: () => set({ pendingNotice: null }),

  checkVault: async () => {
    set({ status: 'checking', error: null })
    try {
      const [vault, vaultSkipped] = await Promise.all([fetchVault(), fetchVaultSkip()])
      if (!vault) {
        set({ status: 'no-vault', vault: null, vaultSkipped })
        return
      }
      if (!keyring.isUnlocked()) {
        // Silent device unlock: only ever *reads* an existing device
        // identity (getDeviceIdentity, not getOrCreateDeviceIdentity) — a
        // mere vault check must never register this browser as a device on
        // its own initiative.
        // IDB unavailable/blocked ⇒ no silent unlock; show the ordinary gate.
        const identity = await getDeviceIdentity().catch(() => undefined)
        const wrap = identity ? vault.wraps.devices[identity.deviceId] : undefined
        if (identity && wrap) {
          try {
            await keyring.unlockWithDeviceWrap(identity.privateKey, wrap, vault.gen)
          } catch {
            // Wrong device key, or a rotation this device hasn't picked up —
            // fall through to the server, then the ordinary locked gate.
          }
        }
        // Server-managed vault: the user chose to let the server unlock it,
        // so a device that isn't trusted needn't ask for the password either.
        // Any failure (server lost its key, rate limit, offline) just falls
        // back to the password prompt.
        if (!keyring.isUnlocked() && vault.access === 'server-managed') {
          const unlocked = await fetchServerUnlock().catch(() => null)
          if (unlocked) await keyring.unlockWithServerKey(unlocked.vk, unlocked.gen).catch(() => {})
        }
      }
      set({ vault, vaultSkipped: false, status: keyring.isUnlocked() ? 'unlocked' : 'locked' })
    } catch (err) {
      set({ status: 'error', error: err instanceof Error ? err.message : 'Failed to load vault' })
    }
  },

  skipVaultCreation: async () => {
    // Persisted first so a reload mid-flight doesn't re-show the prompt
    // having already told the UI it's skipped.
    await putVaultSkip(true)
    set({ vaultSkipped: true })
  },

  resetVaultSkip: async () => {
    set({ vaultSkipped: false })
    await putVaultSkip(false)
  },

  createVault: async (password) => {
    // Transition off 'no-vault' before the keyring's own 'unlocked' event
    // fires below, or the subscriber's guard (see module bottom) would
    // ignore it. pendingNotice is set to a placeholder *before* calling into
    // the keyring at all — not after it resolves — so there is no window,
    // however small, where `status` could already read 'unlocked' while
    // `pendingNotice` is still null (see PendingNotice's doc comment: relying
    // on "set both together after the await" would still leave a real gap
    // between the keyring's internal, synchronous setLockState('unlocked')
    // call and this function's own next line).
    set({ status: 'unlocking', error: null, pendingNotice: { kind: 'recovery-key', recoveryKey: '' } })
    try {
      // A vault deleted earlier (Disable) leaves a tombstone; the new one must
      // start above its key generation so the old key's notes can't land in it.
      const { minGen } = await fetchVaultState()
      const { vault, recoveryKey } = await keyring.createVault(password, 'separate-password', { gen: minGen })
      set({ pendingNotice: { kind: 'recovery-key', recoveryKey } })
      const saved = await putVault(vault, 0, { create: true })
      set({ vault: saved })
    } catch (err) {
      keyring.lock()
      set({ status: 'no-vault', error: err instanceof Error ? err.message : 'Failed to create vault', pendingNotice: null })
      throw err
    }
  },

  unlock: async (password) => {
    const { vault } = get()
    if (!vault) {
      set({ error: 'No vault to unlock' })
      return
    }
    set({ error: null })
    try {
      await keyring.unlockWithPassword(password, vault)
    } catch (err) {
      set({
        error:
          err instanceof keyring.WrongPasswordError
            ? 'Incorrect password'
            : err instanceof Error
              ? err.message
              : 'Failed to unlock',
      })
    }
  },

  unlockAndTrustDevice: async (password) => {
    const { vault } = get()
    if (!vault) {
      set({ error: 'No vault to unlock' })
      return
    }
    set({ error: null })
    try {
      // getOrCreateDeviceIdentity here is the one place this store is
      // allowed to register a new device identity: the user explicitly
      // asked to trust this device by checking the box.
      const identity = await getOrCreateDeviceIdentity()
      const result = await keyring.trustThisDeviceWithPassword(password, vault, identity.publicKey)
      const deviceWrap: VaultDeviceWrap = {
        alg: 'X25519-HKDF-A256GCM',
        pub: toBase64Url(identity.publicKey),
        epk: result.epk,
        iv: result.iv,
        ct: result.ct,
        label: deviceLabel(),
        kind: 'browser',
        createdAt: new Date().toISOString(),
      }
      const updated = await updateVaultWithRetry((current) => {
        const base = current ?? vault
        return { ...base, wraps: { ...base.wraps, devices: { ...base.wraps.devices, [identity.deviceId]: deviceWrap } } }
      })
      set({ vault: updated })
    } catch (err) {
      set({
        error:
          err instanceof keyring.WrongPasswordError
            ? 'Incorrect password'
            : err instanceof Error
              ? err.message
              : 'Failed to unlock',
      })
    }
  },

  addDeviceByCode: async (password, deviceId, devicePublicKey, label) => {
    const { vault } = get()
    if (!vault) {
      set({ error: 'No vault to unlock' })
      return
    }
    set({ error: null })
    try {
      const result = await keyring.trustThisDeviceWithPassword(password, vault, devicePublicKey)
      const deviceWrap: VaultDeviceWrap = {
        alg: 'X25519-HKDF-A256GCM',
        pub: toBase64Url(devicePublicKey),
        epk: result.epk,
        iv: result.iv,
        ct: result.ct,
        label,
        kind: 'browser',
        createdAt: new Date().toISOString(),
      }
      const updated = await updateVaultWithRetry((current) => {
        const base = current ?? vault
        return { ...base, wraps: { ...base.wraps, devices: { ...base.wraps.devices, [deviceId]: deviceWrap } } }
      })
      set({ vault: updated })
    } catch (err) {
      set({
        error:
          err instanceof keyring.WrongPasswordError
            ? 'Incorrect password'
            : err instanceof Error
              ? err.message
              : 'Failed to add device',
      })
    }
  },

  unlockWithRecovery: async (recoveryKey) => {
    const { vault } = get()
    if (!vault) {
      set({ error: 'No vault to unlock' })
      return
    }
    set({ error: null })
    try {
      await keyring.unlockWithRecoveryKey(recoveryKey, vault)
    } catch (err) {
      set({
        error:
          err instanceof keyring.WrongRecoveryKeyError
            ? 'Incorrect recovery key'
            : err instanceof Error
              ? err.message
              : 'Failed to unlock',
      })
    }
  },

  /**
   * `separate-password` vaults rewrap `wraps.password` directly. `login-password`
   * vaults must also replace the login credential in `.auth.json`, which only
   * `POST /api/auth/recover` can do — authorized by a proof of Vault Key
   * possession rather than the old password (Phase 3.5,
   * `feature/e2ee-vault/phase-3.5-login-password-recovery.md`).
   */
  recoverAndSetPassword: async (recoveryKey, newPassword) => {
    const { vault } = get()
    if (!vault) {
      set({ error: 'No vault to unlock' })
      return
    }
    // Placeholder set *before* calling into the keyring — same reasoning as
    // createVault above.
    set({ error: null, pendingNotice: { kind: 'recovery-done' } })
    try {
      if (vault.kekSource === 'login-password') {
        const session = await getSession()
        const email = session?.user?.email
        if (!email) throw new Error('Not signed in')
        await runLoginRecovery(email, recoveryKey, newPassword)
        const fresh = await fetchVault()
        if (fresh) set({ vault: fresh })
        return
      }
      const payload = await keyring.unlockWithRecoveryKeyAndSetPassword(recoveryKey, vault, newPassword)
      const updated = await updateVaultWithRetry((current) => {
        const base = current ?? vault
        return { ...base, kdf: payload.kdf, wraps: { ...base.wraps, password: payload.passwordWrap } }
      })
      set({ vault: updated })
    } catch (err) {
      if (err instanceof LoginRecoveryError) {
        set({ pendingNotice: null, error: loginRecoveryMessage(err.kind) })
        return
      }
      set({
        pendingNotice: null,
        error:
          err instanceof keyring.WrongRecoveryKeyError
            ? 'Incorrect recovery key'
            : err instanceof Error
              ? err.message
              : 'Failed to unlock',
      })
    }
  },

  revokeDevice: async (deviceId) => {
    const { vault } = get()
    if (!vault) return
    const updated = await updateVaultWithRetry((current) => {
      const base = current ?? vault
      const devices = { ...base.wraps.devices }
      delete devices[deviceId]
      return { ...base, wraps: { ...base.wraps, devices } }
    })
    set({ vault: updated })

    const identity = await getDeviceIdentity()
    if (identity && identity.deviceId === deviceId) {
      await forgetDeviceIdentity()
      keyring.lock()
    }
  },

  lock: () => keyring.lock(),

  enableServerManaged: async (password) => {
    const { vault } = get()
    if (!vault) throw new Error('No vault')
    const { kid, pub } = await fetchServerKey()
    // Same construction as trusting a device: the server is, in effect, one
    // more device holding a wrapped copy of the same key. Re-derives the key
    // from the password (the live session key can't be exported).
    const result = await keyring.trustThisDeviceWithPassword(password, vault, fromBase64Url(pub))
    const server: VaultDeviceWrap = {
      alg: 'X25519-HKDF-A256GCM',
      pub,
      epk: result.epk,
      iv: result.iv,
      ct: result.ct,
      label: 'Server',
      kind: 'server',
      keyId: kid,
      createdAt: new Date().toISOString(),
    }
    const updated = await updateVaultWithRetry((current) => {
      const { serverAccessRevokedAtGen: _owed, ...rest } = current
      return { ...rest, access: 'server-managed', wraps: { ...current.wraps, server } }
    })
    set({ vault: updated })
  },

  disableServerManaged: async () => {
    const updated = await updateVaultWithRetry((current) => {
      const { server: _server, ...wraps } = current.wraps
      return { ...current, access: 'zero-knowledge', wraps, serverAccessRevokedAtGen: current.gen }
    })
    set({ vault: updated })
  },

  finishDisable: async () => {
    // Status first: the keyring subscriber below ignores lock events while
    // `no-vault`, so locking afterwards can't flip the store to 'locked'.
    set({ status: 'no-vault', vault: null, vaultSkipped: true, error: null, pendingNotice: null })
    await forgetDeviceIdentity()
    keyring.lock()
    await putVaultSkip(true)
  },

  clearError: () => set({ error: null }),
}))

/**
 * Mirrors the keyring's lock state into the store whenever the keyring
 * changes it on its own initiative — most importantly, auto-lock firing
 * asynchronously with no UI action to set `status` for it.
 *
 * Guarded against `checking`/`no-vault`/`error`: those describe whether a
 * vault record exists or could be fetched at all, which the keyring has no
 * opinion on, so a stray event must never flip the store out of them. Every
 * store action that's about to trigger a keyring lock-state change (`unlock`,
 * `createVault`) transitions `status` off those values *before* calling into
 * the keyring, so this guard never blocks a real transition — see the
 * comment in `createVault` above for the case that actually depends on it.
 */
keyring.subscribe((state) => {
  const current = useVaultStore.getState().status
  if (current === 'checking' || current === 'no-vault' || current === 'error') return
  useVaultStore.setState({ status: state })
})
