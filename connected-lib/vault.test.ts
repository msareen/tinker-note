import { describe, expect, test } from 'bun:test'
import { VaultSession, flattenMdPaths } from './src/vault'
import { TinkerApiError, TinkerConfigError, type TinkerClient, type TreeNode, type VaultResult } from './src/api'
import { isEnvelope, decodeEnvelopeId, type DeviceWrap } from './src/crypto'
import * as primitives from '../lib/crypto/primitives'

interface FakeOptions {
  /** Present -> an encrypted vault; absent -> GET /api/vault 404s (plaintext vault). */
  vault?: VaultResult
  keyId?: string
  x25519PrivateKey?: Buffer
  /** Error body for a 409 from search (`undefined` = no search failure). */
  search409?: { error?: string }
  /** Paths whose read() throws a 500. */
  failingReads?: string[]
}

interface Fake {
  client: TinkerClient
  notes: Record<string, string>
  writes: { path: string; content: string; forceUpdate?: boolean }[]
  vaultFetches: number
}

/**
 * An in-memory TinkerClient. `write` follows the real contract in api.ts: POST
 * (create) unless `forceUpdate`, and a create on an existing path falls back to PUT.
 */
function fakeClient(initial: Record<string, string>, opts: FakeOptions = {}): Fake {
  const notes = { ...initial }
  const fake: Fake = { client: null as unknown as TinkerClient, notes, writes: [], vaultFetches: 0 }
  const tree = (): TreeNode[] => {
    const nested = Object.keys(notes).filter((p) => p.startsWith('a/'))
    const flat = Object.keys(notes).filter((p) => !p.includes('/'))
    return [
      { name: 'a', type: 'folder', path: 'a', children: nested.map((p) => ({ name: p.slice(2), type: 'file' as const, path: p })) },
      ...flat.map((p) => ({ name: p, type: 'file' as const, path: p })),
    ]
  }
  fake.client = {
    config: { apiUrl: 'http://x', email: 'a@b.c', keyId: opts.keyId ?? 'kid-1', privateKey: '', x25519PrivateKey: opts.x25519PrivateKey },
    listTree: async () => ({ tree: tree(), cachedAt: 0, pinned: [], ordering: {} }),
    read: async (p: string) => {
      if (opts.failingReads?.includes(p)) throw new TinkerApiError('boom', 500)
      if (!(p in notes)) throw new TinkerApiError('not found', 404)
      return { content: notes[p] } as never
    },
    write: async (p: string, content: string, o?: { forceUpdate?: boolean }) => {
      fake.writes.push({ path: p, content, forceUpdate: o?.forceUpdate })
      const created = !o?.forceUpdate && !(p in notes)
      notes[p] = content
      return { created, body: {} } as never
    },
    search: async () => {
      if (opts.search409) throw new TinkerApiError('refused', 409, opts.search409)
      return { results: [{ path: 'server', matches: [] }] }
    },
    getVault: async () => {
      fake.vaultFetches++
      if (!opts.vault) throw new TinkerApiError('no vault', 404)
      return opts.vault
    },
  } as unknown as TinkerClient
  return fake
}

describe('VaultSession on a plaintext vault', () => {
  test('decryptIfNeeded / encryptIfNeeded pass content through unchanged', async () => {
    const s = new VaultSession(fakeClient({}).client)
    expect(await s.decryptIfNeeded('# hi')).toBe('# hi')
    expect(await s.encryptIfNeeded('# hi', 'x.md')).toEqual({ content: '# hi', exists: false })
  })

  test('writeNote creates, then updates, sending plaintext both times', async () => {
    const fake = fakeClient({})
    const s = new VaultSession(fake.client)
    expect((await s.writeNote('n.md', 'one')).created).toBe(true)
    expect((await s.writeNote('n.md', 'two')).created).toBe(false)
    expect(fake.notes['n.md']).toBe('two')
    expect(fake.writes.map((w) => w.content)).toEqual(['one', 'two'])
  })

  test('writeNote passes an explicit forceUpdate through', async () => {
    const fake = fakeClient({ 'n.md': 'old' })
    await new VaultSession(fake.client).writeNote('n.md', 'new', { forceUpdate: true })
    expect(fake.writes[0].forceUpdate).toBe(true)
  })

  test('search uses the server result when it works', async () => {
    const s = new VaultSession(fakeClient({}).client)
    expect((await s.search('x')).results[0].path).toBe('server')
  })

  test('search falls back to local, per-line + filename matching, on 409 vault-encrypted', async () => {
    const fake = fakeClient({ 'a/one.md': 'alpha\nNeedle here\n', 'two.md': 'nothing' }, { search409: { error: 'vault-encrypted' } })
    const s = new VaultSession(fake.client)
    expect((await s.search('needle')).results).toEqual([{ path: 'a/one.md', matches: [{ line: 2, text: 'Needle here' }] }])
    // filename-only match is reported with line 0
    expect((await s.localSearch('two')).results[0]).toEqual({ path: 'two.md', matches: [{ line: 0, text: 'two.md' }] })
  })

  test('a 409 that is not vault-encrypted is not mistaken for an encrypted vault', async () => {
    const fake = fakeClient({}, { search409: { error: 'something-else' } })
    await expect(new VaultSession(fake.client).search('x')).rejects.toThrow('refused')
  })

  test('local search skips a note that fails to read instead of failing the whole search', async () => {
    const fake = fakeClient({ 'a/bad.md': 'needle', 'good.md': 'needle' }, { failingReads: ['a/bad.md'] })
    const { results } = await new VaultSession(fake.client).localSearch('needle')
    expect(results.map((r) => r.path)).toEqual(['good.md'])
  })

  test('a non-409 search error is not swallowed', async () => {
    const fake = fakeClient({})
    fake.client.search = async () => {
      throw new TinkerApiError('boom', 500)
    }
    await expect(new VaultSession(fake.client).search('x')).rejects.toThrow('boom')
  })

  test('the vault record is fetched once, even by concurrent callers', async () => {
    const fake = fakeClient({})
    const s = new VaultSession(fake.client)
    await Promise.all([s.getVault(), s.getVault(), s.encryptIfNeeded('x', 'x.md')])
    expect(fake.vaultFetches).toBe(1)
  })
})

/** Builds a device wrap the way lib/crypto/keyring.ts#wrapVaultKeyForDevice does (see crypto.test.ts). */
async function makeDeviceWrap(vk: primitives.Bytes): Promise<{ devicePrivateKey: Buffer; wrap: DeviceWrap }> {
  const device = primitives.generateX25519KeyPair()
  const ephemeral = primitives.generateX25519KeyPair()
  const sharedSecret = primitives.x25519SharedSecret(ephemeral.secretKey, device.publicKey)
  const wrapKey = await primitives.hkdfSha256(sharedSecret, 'tnk.v1.device')
  const iv = primitives.randomBytes(12)
  const ct = await primitives.aesGcmEncrypt(wrapKey, iv, vk)
  return {
    devicePrivateKey: Buffer.from(device.secretKey),
    wrap: { epk: primitives.toBase64Url(ephemeral.publicKey), iv: primitives.toBase64Url(iv), ct: primitives.toBase64Url(ct) },
  }
}

async function encryptedVault() {
  const { devicePrivateKey, wrap } = await makeDeviceWrap(primitives.randomBytes(32))
  const vault = { gen: 1, wraps: { devices: { 'kid-1': wrap } } } as unknown as VaultResult
  return { vault, devicePrivateKey }
}

describe('VaultSession on an encrypted vault', () => {
  test('writes an envelope, reads it back as plaintext, and keeps the envelope id across updates', async () => {
    const { vault, devicePrivateKey } = await encryptedVault()
    const fake = fakeClient({}, { vault, x25519PrivateKey: devicePrivateKey })
    const s = new VaultSession(fake.client)

    expect((await s.writeNote('n.md', '# secret one')).created).toBe(true)
    const first = fake.notes['n.md']
    expect(isEnvelope(first)).toBe(true)
    expect(first).not.toContain('secret')
    expect((await s.readNote('n.md')).content).toBe('# secret one')

    // The update finds the existing note (so it PUTs directly) and reuses its envelope id.
    expect((await s.writeNote('n.md', '# secret two')).created).toBe(false)
    expect(fake.writes[1].forceUpdate).toBe(true)
    expect(decodeEnvelopeId(fake.notes['n.md'])).toBe(decodeEnvelopeId(first))
    expect((await s.readNote('n.md')).content).toBe('# secret two')
  })

  test('encrypting over an existing plaintext note marks it as existing and mints a fresh id', async () => {
    const { vault, devicePrivateKey } = await encryptedVault()
    const fake = fakeClient({ 'old.md': 'plain' }, { vault, x25519PrivateKey: devicePrivateKey })
    const { content, exists } = await new VaultSession(fake.client).encryptIfNeeded('new', 'old.md')
    expect(exists).toBe(true)
    expect(isEnvelope(content)).toBe(true)
  })

  test("a non-404 error while probing for the existing note is rethrown, not treated as 'new'", async () => {
    const { vault, devicePrivateKey } = await encryptedVault()
    const fake = fakeClient({}, { vault, x25519PrivateKey: devicePrivateKey, failingReads: ['n.md'] })
    await expect(new VaultSession(fake.client).encryptIfNeeded('x', 'n.md')).rejects.toThrow('boom')
  })

  test('local search decrypts notes and finds matches inside them', async () => {
    const { vault, devicePrivateKey } = await encryptedVault()
    const fake = fakeClient({}, { vault, x25519PrivateKey: devicePrivateKey, search409: { error: 'vault-encrypted' } })
    const s = new VaultSession(fake.client)
    await s.writeNote('a/doc.md', 'first\nthe needle line\n')
    expect((await s.search('NEEDLE')).results).toEqual([{ path: 'a/doc.md', matches: [{ line: 2, text: 'the needle line' }] }])
  })

  test('a key without an X25519 key gets a clear error — including from search, not "no matches"', async () => {
    const { vault } = await encryptedVault()
    const fake = fakeClient({ 'a/doc.md': 'x' }, { vault })
    const s = new VaultSession(fake.client)
    await expect(s.encryptIfNeeded('x', 'n.md')).rejects.toThrow(TinkerConfigError)
    await expect(s.localSearch('x')).rejects.toThrow(/predates vault-decryption/)
  })

  test('a key with no wrap in this vault gets a clear error', async () => {
    const { vault, devicePrivateKey } = await encryptedVault()
    const fake = fakeClient({}, { vault, x25519PrivateKey: devicePrivateKey, keyId: 'some-other-key' })
    await expect(new VaultSession(fake.client).encryptIfNeeded('x', 'n.md')).rejects.toThrow(/no wrap for this vault/)
  })
})

describe('flattenMdPaths', () => {
  test('keeps only .md files, recursively', () => {
    const tree: TreeNode[] = [
      { name: 'f', type: 'folder', path: 'f', children: [{ name: 'a.md', type: 'file', path: 'f/a.md' }, { name: 'b.png', type: 'file', path: 'f/b.png' }] },
      { name: 'c.md', type: 'file', path: 'c.md' },
    ]
    expect(flattenMdPaths(tree)).toEqual(['f/a.md', 'c.md'])
  })
})
