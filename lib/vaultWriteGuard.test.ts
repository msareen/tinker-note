import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { checkMediaWrite, checkNoteWrite } from '@/lib/vaultWriteGuard'
import {
  deleteVault,
  minimumNewVaultGen,
  readTombstone,
  readVault,
  updateVault,
  validateVaultInput,
  VaultGenTooLowError,
  VaultMissingError,
} from '@/lib/vaultStore'
import { encodeEnvelope } from '@/lib/crypto/envelope'
import type { MediaEntry, VaultFile } from '@/types/api'

function envelope(gen: number): string {
  return encodeEnvelope({ tnk: 1, id: 'id-1', alg: 'A256GCM', gen, rk: 'rk', iv: 'iv', plen: 1 } as never, 'Y2lwaGVy')
}

function vault(gen: number, state: 'running' | 'done' = 'done'): Omit<VaultFile, 'rev'> {
  return {
    version: 1,
    gen,
    kdf: { alg: 'argon2id', m: 1, t: 1, p: 1, salt: 's' },
    kekSource: 'separate-password',
    enrollment: { state },
    wraps: { password: { alg: 'AES-KW', ct: 'c', createdAt: 'now' }, devices: {} },
    identity: { x25519Pub: 'p', wrappedPriv: { iv: 'i', ct: 'c' } },
  }
}
const full = (v: Omit<VaultFile, 'rev'>, rev = 1): VaultFile => ({ ...v, rev })
const media = (gen: number) => ({ wrappedKey: 'w', noncePrefix: 'n', chunkSize: 65536, plaintextSize: 1, gen }) as MediaEntry['encryption']

describe('checkNoteWrite', () => {
  test('envelope with no vault → no-vault', () => {
    expect(checkNoteWrite(envelope(1), null)?.body.error).toBe('no-vault')
  })
  test('envelope from an older key generation → stale-vault', () => {
    const r = checkNoteWrite(envelope(1), full(vault(2)))
    expect(r?.body.error).toBe('stale-vault')
    expect(r?.body.vaultGen).toBe(2)
  })
  test('current or next generation (mid-rotation) is accepted', () => {
    expect(checkNoteWrite(envelope(2), full(vault(2)))).toBeNull()
    expect(checkNoteWrite(envelope(3), full(vault(2)))).toBeNull()
  })
  test('plaintext: refused once fully encrypted, accepted while converting or with no vault', () => {
    expect(checkNoteWrite('hello', full(vault(1, 'done')))?.body.error).toBe('vault-encrypted')
    expect(checkNoteWrite('hello', full(vault(1, 'running')))).toBeNull()
    expect(checkNoteWrite('hello', null)).toBeNull()
  })
})

describe('checkMediaWrite', () => {
  test('mirrors the note rules', () => {
    expect(checkMediaWrite(media(1), null)?.body.error).toBe('no-vault')
    expect(checkMediaWrite(media(1), full(vault(2)))?.body.error).toBe('stale-vault')
    expect(checkMediaWrite(media(2), full(vault(2)))).toBeNull()
    expect(checkMediaWrite(undefined, full(vault(2, 'done')))?.body.error).toBe('vault-encrypted')
    expect(checkMediaWrite(undefined, null)).toBeNull()
  })
})

describe('vault tombstone', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tn-tombstone-'))
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  test('an update with no vault is refused unless it is an explicit create', async () => {
    await expect(updateVault(dir, vault(1), 0)).rejects.toBeInstanceOf(VaultMissingError)
    const created = await updateVault(dir, vault(1), 0, { create: true })
    expect(created.rev).toBe(1)
  })

  test('a vault created after a delete starts above the old one, so its notes read as stale', async () => {
    await updateVault(dir, vault(1), 0, { create: true })
    await updateVault(dir, vault(3), 1) // rotated twice → gen 3, rev 2
    await deleteVault(dir, 2)
    expect(await readVault(dir)).toBeNull()
    expect(await readTombstone(dir)).toMatchObject({ lastRev: 2, lastGen: 3 })
    expect(await minimumNewVaultGen(dir)).toBe(4)

    await expect(updateVault(dir, vault(3), 0, { create: true })).rejects.toBeInstanceOf(VaultGenTooLowError)
    const again = await updateVault(dir, vault(4), 0, { create: true })
    expect(again.rev).toBe(3) // rev keeps counting too, so a cached rev can never match
    // A note written with the deleted vault's key is refused by the new one.
    expect(checkNoteWrite(envelope(3), again)?.body.error).toBe('stale-vault')
  })

  test('the tombstone only ever moves up', async () => {
    await updateVault(dir, vault(5), 0, { create: true })
    await deleteVault(dir, 1)
    await updateVault(dir, vault(6), 0, { create: true })
    await deleteVault(dir, 2)
    expect(await readTombstone(dir)).toMatchObject({ lastRev: 2, lastGen: 6 })
  })
})

describe('validateVaultInput: server-managed', () => {
  const server = { alg: 'X25519-HKDF-A256GCM', pub: 'p', epk: 'e', iv: 'i', ct: 'c', label: 'Server', kind: 'server', keyId: 'sk1', createdAt: 'now' }
  test('access and the server copy must be set together', () => {
    expect('value' in validateVaultInput({ ...vault(1), access: 'server-managed', wraps: { ...vault(1).wraps, server } })).toBe(true)
    expect('error' in validateVaultInput({ ...vault(1), access: 'server-managed' })).toBe(true)
    expect('error' in validateVaultInput({ ...vault(1), wraps: { ...vault(1).wraps, server } })).toBe(true)
  })
  test('the server copy needs kind server and a key id', () => {
    const bad = { ...server, keyId: undefined }
    expect('error' in validateVaultInput({ ...vault(1), access: 'server-managed', wraps: { ...vault(1).wraps, server: bad } })).toBe(true)
    const asDevice = { ...server, kind: 'browser' }
    expect('error' in validateVaultInput({ ...vault(1), access: 'server-managed', wraps: { ...vault(1).wraps, server: asDevice } })).toBe(true)
  })
  test('a server-kind wrap is not accepted as a device', () => {
    expect('error' in validateVaultInput({ ...vault(1), wraps: { ...vault(1).wraps, devices: { d1: server } } })).toBe(true)
  })
})
