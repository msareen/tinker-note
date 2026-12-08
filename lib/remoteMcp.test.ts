import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { remoteMcpStatus } from '@/lib/remoteMcp'
import { setRemoteMcpEnabled, readAppState } from '@/lib/appState'
import { updateVault } from '@/lib/vaultStore'
import type { VaultFile } from '@/types/api'

const base: Omit<VaultFile, 'rev'> = {
  version: 1,
  gen: 1,
  kdf: { alg: 'argon2id', m: 1, t: 1, p: 1, salt: 's' },
  kekSource: 'login-password',
  enrollment: { state: 'done' },
  wraps: { password: { alg: 'AES-KW', ct: 'c', createdAt: 'now' }, devices: {} },
  identity: { x25519Pub: 'p', wrappedPriv: { iv: 'i', ct: 'c' } },
}
const server = { alg: 'X25519-HKDF-A256GCM' as const, pub: 'p', epk: 'e', iv: 'i', ct: 'c', label: 'Server', kind: 'server' as const, keyId: 'sk1', createdAt: 'now' }

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tn-remotemcp-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('remoteMcpStatus', () => {
  test('off by default', async () => {
    expect(await remoteMcpStatus(dir)).toEqual({ allowed: false, reason: 'disabled' })
    expect((await readAppState(dir)).remoteMcpEnabled).toBe(false)
  })

  test('no vault + switched on → allowed', async () => {
    await setRemoteMcpEnabled(dir, true)
    expect(await remoteMcpStatus(dir)).toEqual({ allowed: true })
  })

  test('a zero-knowledge vault is never served, whatever the setting', async () => {
    await setRemoteMcpEnabled(dir, true)
    await updateVault(dir, base, 0, { create: true })
    expect(await remoteMcpStatus(dir)).toEqual({ allowed: false, reason: 'zero-knowledge' })
  })

  test('server-managed + switched on → allowed; switching back to end-to-end stops it at once', async () => {
    await setRemoteMcpEnabled(dir, true)
    const v = await updateVault(dir, { ...base, access: 'server-managed', wraps: { ...base.wraps, server } }, 0, { create: true })
    expect(await remoteMcpStatus(dir)).toEqual({ allowed: true })
    const { server: _s, ...wraps } = v.wraps
    await updateVault(dir, { ...base, access: 'zero-knowledge', wraps }, v.rev)
    expect(await remoteMcpStatus(dir)).toEqual({ allowed: false, reason: 'zero-knowledge' })
  })

  test('switching it off keeps the rest of the app state', async () => {
    await setRemoteMcpEnabled(dir, true)
    await setRemoteMcpEnabled(dir, false)
    expect(await remoteMcpStatus(dir)).toEqual({ allowed: false, reason: 'disabled' })
  })
})
