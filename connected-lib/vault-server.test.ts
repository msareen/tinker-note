import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import { VaultSession } from './src/vault'
import { TinkerApiError, TinkerConfigError, type TinkerClient, type VaultResult } from './src/api'
import {
  b64u,
  decodeEnvelopeId,
  decryptEnvelopeWithVaultKey,
  encryptEnvelopeWithVaultKey,
  wrapVaultKeyForPublicKey,
  x25519PublicFromPrivate,
} from './src/crypto'

/**
 * VaultSession against a **server-managed** vault: a key with no X25519 part
 * (a remote MCP key, or a v1 key) asks the server to unlock it; a key with its
 * own device wrap still decrypts locally; and a session that outlives a vault
 * change re-reads the vault instead of writing with a dead key.
 */

function vaultRecord(gen: number, rev: number, access: VaultResult['access'], devices: VaultResult['wraps']['devices'] = {}): VaultResult {
  return {
    version: 1,
    rev,
    gen,
    kdf: { alg: 'argon2id', m: 1, t: 1, p: 1, salt: 's' },
    kekSource: 'login-password',
    enrollment: { state: 'done' },
    wraps: { password: { alg: 'AES-KW', ct: 'c' }, devices },
    identity: { x25519Pub: 'p', wrappedPriv: { iv: 'i', ct: 'c' } },
    ...(access ? { access } : {}),
  }
}

interface FakeServer {
  vault: VaultResult | null
  vk: Buffer
  notes: Record<string, string>
  unlocks: number
  /** Refuse the next N writes with this 409 code. */
  refuseWrites?: { code: string; times: number; then?: () => void }
}

function fakeClient(server: FakeServer, cfg: { x25519PrivateKey?: Buffer; keyId?: string } = {}): TinkerClient {
  return {
    config: { apiUrl: 'http://x', email: 'a@b.c', keyId: cfg.keyId ?? 'kid-1', privateKey: '', x25519PrivateKey: cfg.x25519PrivateKey },
    read: async (p: string) => {
      if (!(p in server.notes)) throw new TinkerApiError('not found', 404)
      return { content: server.notes[p] } as never
    },
    write: async (p: string, content: string) => {
      if (server.refuseWrites && server.refuseWrites.times > 0) {
        server.refuseWrites.times--
        const code = server.refuseWrites.code
        server.refuseWrites.then?.()
        throw new TinkerApiError('refused', 409, { error: code })
      }
      server.notes[p] = content
      return { created: true, body: {} } as never
    },
    getVault: async () => {
      if (!server.vault) throw new TinkerApiError('no vault', 404)
      return server.vault
    },
    unlockVault: async () => {
      server.unlocks++
      if (server.vault?.access !== 'server-managed') throw new TinkerApiError('not server-managed', 403)
      return { vk: b64u(server.vk), gen: server.vault.gen }
    },
  } as unknown as TinkerClient
}

describe('VaultSession: server-managed vault', () => {
  test('a key without an X25519 part reads and writes through a server unlock, once per session', async () => {
    const vk = crypto.randomBytes(32)
    const server: FakeServer = {
      vault: vaultRecord(1, 1, 'server-managed'),
      vk,
      notes: { 'a.md': encryptEnvelopeWithVaultKey('secret', vk, 'id-a', 1) },
      unlocks: 0,
    }
    const s = new VaultSession(fakeClient(server))
    expect((await s.readNote('a.md')).content).toBe('secret')
    await s.writeNote('b.md', 'new note')
    expect(decryptEnvelopeWithVaultKey(server.notes['b.md'], vk)).toBe('new note')
    expect(server.unlocks).toBe(1)
    expect(await s.vaultSummary()).toEqual({ vault: 'server-managed', unlock: 'server' })
  })

  test('a key with its own device wrap decrypts locally, never asking the server', async () => {
    const vk = crypto.randomBytes(32)
    const devicePriv = crypto.randomBytes(32)
    const wrap = wrapVaultKeyForPublicKey(vk, x25519PublicFromPrivate(devicePriv))
    const server: FakeServer = {
      vault: vaultRecord(1, 1, 'server-managed', { 'kid-1': { ...wrap, label: 'cli', kind: 'api-key', createdAt: 'now' } as never }),
      vk,
      notes: { 'a.md': encryptEnvelopeWithVaultKey('local', vk, 'id-a', 1) },
      unlocks: 0,
    }
    const s = new VaultSession(fakeClient(server, { x25519PrivateKey: devicePriv }))
    expect((await s.readNote('a.md')).content).toBe('local')
    expect(server.unlocks).toBe(0)
    expect((await s.vaultSummary()).unlock).toBe('device')
  })

  test('an end-to-end vault is never sent to the server for unlocking', async () => {
    const server: FakeServer = { vault: vaultRecord(1, 1, 'zero-knowledge'), vk: crypto.randomBytes(32), notes: {}, unlocks: 0 }
    server.notes['a.md'] = encryptEnvelopeWithVaultKey('x', server.vk, 'id', 1)
    const s = new VaultSession(fakeClient(server))
    await expect(s.readNote('a.md')).rejects.toBeInstanceOf(TinkerConfigError)
    expect(server.unlocks).toBe(0)
    expect(await s.vaultSummary()).toEqual({ vault: 'end-to-end', unlock: null })
  })
})

describe('VaultSession: the vault changes mid-session', () => {
  test('invalidate() during an in-flight write never zeroes the key that write is using', async () => {
    const vk = crypto.randomBytes(32)
    const server: FakeServer = {
      vault: vaultRecord(1, 1, 'server-managed'),
      vk: Buffer.from(vk),
      notes: { 'a.md': encryptEnvelopeWithVaultKey('v1', vk, 'id-a', 1) },
      unlocks: 0,
    }
    const client = fakeClient(server)
    // Hold the write between taking the key and encrypting with it (the
    // existing-note read), and invalidate the session meanwhile — as a
    // concurrent MCP tool call hitting an undecryptable note would.
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const read = client.read.bind(client)
    let reads = 0
    client.read = (async (p: string) => {
      if (++reads === 1) await gate
      return read(p)
    }) as typeof client.read
    const s = new VaultSession(client)
    await s.getVault()
    const writing = s.writeNote('a.md', 'v2')
    await new Promise((r) => setTimeout(r, 10))
    s.invalidate()
    release()
    await writing
    expect(decryptEnvelopeWithVaultKey(server.notes['a.md'], vk)).toBe('v2')
  })

  test('a stale-vault refusal re-reads the vault and re-encrypts under the new key, keeping the note id', async () => {
    const oldVk = crypto.randomBytes(32)
    const newVk = crypto.randomBytes(32)
    const server: FakeServer = {
      vault: vaultRecord(1, 1, 'server-managed'),
      vk: oldVk,
      notes: { 'a.md': encryptEnvelopeWithVaultKey('v1', oldVk, 'id-a', 1) },
      unlocks: 0,
    }
    const s = new VaultSession(fakeClient(server))
    expect((await s.readNote('a.md')).content).toBe('v1')

    // Rotated on another device: gen 2, new key. The note was re-encrypted too.
    server.vault = vaultRecord(2, 2, 'server-managed')
    server.vk = newVk
    server.notes['a.md'] = encryptEnvelopeWithVaultKey('v1', newVk, 'id-a', 2)
    server.refuseWrites = { code: 'stale-vault', times: 1 }

    await s.writeNote('a.md', 'v2')
    expect(decryptEnvelopeWithVaultKey(server.notes['a.md'], newVk)).toBe('v2')
    expect(decodeEnvelopeId(server.notes['a.md'])).toBe('id-a')
    expect(server.unlocks).toBe(2)
  })

  test('an envelope the cached key cannot open triggers one re-read', async () => {
    const oldVk = crypto.randomBytes(32)
    const newVk = crypto.randomBytes(32)
    const server: FakeServer = { vault: vaultRecord(1, 1, 'server-managed'), vk: oldVk, notes: {}, unlocks: 0 }
    server.notes['a.md'] = encryptEnvelopeWithVaultKey('first', oldVk, 'id-a', 1)
    const s = new VaultSession(fakeClient(server))
    expect((await s.readNote('a.md')).content).toBe('first')

    server.vault = vaultRecord(2, 2, 'server-managed')
    server.vk = newVk
    server.notes['b.md'] = encryptEnvelopeWithVaultKey('second', newVk, 'id-b', 2)
    expect((await s.readNote('b.md')).content).toBe('second')
  })

  test('encryption turned off: a no-vault refusal re-reads and sends plaintext', async () => {
    const vk = crypto.randomBytes(32)
    const server: FakeServer = { vault: vaultRecord(1, 1, 'server-managed'), vk, notes: {}, unlocks: 0 }
    const s = new VaultSession(fakeClient(server))
    await s.writeNote('a.md', 'enc') // encrypted while the vault exists
    server.vault = null
    server.refuseWrites = { code: 'no-vault', times: 1 }
    await s.writeNote('a.md', 'plain now')
    expect(server.notes['a.md']).toBe('plain now')
  })

  test('an ordinary 409 is not retried', async () => {
    const server: FakeServer = { vault: null, vk: crypto.randomBytes(32), notes: {}, unlocks: 0, refuseWrites: { code: 'File already exists', times: 2 } }
    const s = new VaultSession(fakeClient(server))
    await expect(s.writeNote('a.md', 'x')).rejects.toBeInstanceOf(TinkerApiError)
    expect(server.refuseWrites!.times).toBe(1)
  })
})
