import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { scanVault } from '@/lib/vaultScan'
import { deleteVault, updateVault, VaultConflictError, validateVaultInput } from '@/lib/vaultStore'
import { readRecycleContent, readRecycleJson, writeRecycleContent, writeRecycleJson, RecycleNotFoundError } from '@/lib/recycle'
import { readMediaJson, replaceMediaContent, writeMediaJson } from '@/lib/media'
import type { VaultFile } from '@/types/api'

const ENVELOPE = '---\ntnk: 1\nid: abc\n---\nciphertext-goes-here'
const PLAIN = '---\ndate: x\n---\n\nhello'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tn-vaultscan-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

async function put(rel: string, content: string | Buffer) {
  const abs = path.join(dir, rel)
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, content)
}

function vaultRecord(state: 'running' | 'done', direction?: 'encrypting' | 'decrypting'): Omit<VaultFile, 'rev'> {
  return {
    version: 1,
    gen: 1,
    kdf: { alg: 'argon2id', m: 1, t: 1, p: 1, salt: 's' },
    kekSource: 'separate-password',
    enrollment: { state, ...(direction ? { direction } : {}) },
    wraps: { password: { alg: 'AES-KW', ct: 'c', createdAt: 'now' }, devices: {} },
    identity: { x25519Pub: 'p', wrappedPriv: { iv: 'i', ct: 'c' } },
  }
}

describe('scanVault', () => {
  test('counts plaintext and envelope notes, including nested ones', async () => {
    await put('a.md', PLAIN)
    await put('deep/er/b.md', ENVELOPE)
    await put('deep/c.md', ENVELOPE)
    const scan = await scanVault(dir)
    expect(scan.plaintextNotes).toBe(1)
    expect(scan.envelopeNotes).toBe(2)
  })

  test('ignores hidden files and folders, and non-markdown files', async () => {
    await put('.hidden/x.md', PLAIN)
    await put('.published/post.md', PLAIN)
    await put('.shared/s.md', PLAIN)
    await put('notes.txt', PLAIN)
    await put('real.md', PLAIN)
    const scan = await scanVault(dir)
    expect(scan.plaintextNotes).toBe(1)
    expect(scan.envelopeNotes).toBe(0)
  })

  test('does not mistake a plaintext note that opens with frontmatter for an envelope', async () => {
    await put('a.md', '---\ntitle: tnk\ntnk: not-first\n---\nbody')
    expect((await scanVault(dir)).envelopeNotes).toBe(0)
  })

  test('counts the recycle bin separately, ignoring its index file', async () => {
    await put('.recycle/old__1.md', PLAIN)
    await put('.recycle/old__2.md', ENVELOPE)
    await put('.recycle/.recycle.json', '{"version":1,"entries":[]}')
    const scan = await scanVault(dir)
    expect(scan.plaintextRecycle).toBe(1)
    expect(scan.envelopeRecycle).toBe(1)
    expect(scan.plaintextNotes).toBe(0) // the bin is not part of the tree
  })

  test('counts attachments by whether they carry encryption metadata', async () => {
    const base = { name: 'n', filename: 'f', type: 'image/png', size: 1, uploadedAt: 'x' }
    await writeMediaJson(dir, {
      version: 1,
      entries: [
        { ...base, id: '1' },
        { ...base, id: '2', encryption: { wrappedKey: 'w', noncePrefix: 'n', chunkSize: 1, plaintextSize: 1, gen: 1 } },
        { ...base, id: '3', encryption: { wrappedKey: 'w', noncePrefix: 'n', chunkSize: 1, plaintextSize: 1, gen: 1 } },
      ],
    })
    const scan = await scanVault(dir)
    expect(scan.plaintextMedia).toBe(1)
    expect(scan.encryptedMedia).toBe(2)
  })

  test('an empty directory is all zeros', async () => {
    expect(await scanVault(dir)).toEqual({
      plaintextNotes: 0,
      envelopeNotes: 0,
      plaintextRecycle: 0,
      envelopeRecycle: 0,
      plaintextMedia: 0,
      encryptedMedia: 0,
      plaintextPluginData: 0,
      envelopePluginData: 0,
    })
  })

  test('a very short note is handled', async () => {
    await put('empty.md', '')
    await put('tiny.md', '---')
    const scan = await scanVault(dir)
    expect(scan.plaintextNotes).toBe(2)
  })
})

describe('deleteVault', () => {
  test('removes the file when rev matches', async () => {
    await updateVault(dir, vaultRecord('running', 'decrypting'), 0, { create: true })
    await deleteVault(dir, 1)
    await expect(fs.access(path.join(dir, '.vault.json'))).rejects.toThrow()
  })
  test('refuses a stale rev and leaves the vault in place', async () => {
    await updateVault(dir, vaultRecord('running'), 0, { create: true })
    await expect(deleteVault(dir, 99)).rejects.toBeInstanceOf(VaultConflictError)
    await fs.access(path.join(dir, '.vault.json'))
  })
  test('is a no-op when there is no vault', async () => {
    await deleteVault(dir, 0)
  })
})

describe('validateVaultInput — enrollment.direction', () => {
  test('accepts the two directions and none', () => {
    for (const direction of [undefined, 'encrypting', 'decrypting'] as const) {
      expect('value' in validateVaultInput(vaultRecord('running', direction))).toBe(true)
    }
  })
  test('rejects anything else', () => {
    const bad = { ...vaultRecord('running'), enrollment: { state: 'running', direction: 'sideways' } }
    expect(validateVaultInput(bad)).toEqual({ error: 'invalid enrollment.direction' })
  })
})

describe('recycle content', () => {
  async function seedEntry() {
    await put('.recycle/old__id1.md', PLAIN)
    await writeRecycleJson(dir, {
      version: 1,
      entries: [{ id: 'id1', fileName: 'old.md', fileRecycleName: 'old__id1.md', fileLocation: '', deletedAt: 't', size: 1 }],
    })
  }

  test('reads and replaces content, keeping the name and updating size', async () => {
    await seedEntry()
    expect((await readRecycleContent('id1', dir)).content).toBe(PLAIN)

    await writeRecycleContent('id1', ENVELOPE, dir)

    expect((await readRecycleContent('id1', dir)).content).toBe(ENVELOPE)
    const index = await readRecycleJson(dir)
    expect(index.entries[0].fileRecycleName).toBe('old__id1.md')
    expect(index.entries[0].size).toBe(Buffer.byteLength(ENVELOPE))
  })

  test('keeps the file\'s modification time (the deletion time)', async () => {
    await seedEntry()
    const abs = path.join(dir, '.recycle', 'old__id1.md')
    const when = new Date('2024-01-02T03:04:05Z')
    await fs.utimes(abs, when, when)
    await writeRecycleContent('id1', ENVELOPE, dir)
    expect(Math.floor((await fs.stat(abs)).mtimeMs / 1000)).toBe(Math.floor(when.getTime() / 1000))
  })

  test('leaves no temp file behind', async () => {
    await seedEntry()
    await writeRecycleContent('id1', ENVELOPE, dir)
    expect((await fs.readdir(path.join(dir, '.recycle'))).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  test('unknown id is a RecycleNotFoundError', async () => {
    await seedEntry()
    await expect(readRecycleContent('nope', dir)).rejects.toBeInstanceOf(RecycleNotFoundError)
    await expect(writeRecycleContent('nope', 'x', dir)).rejects.toBeInstanceOf(RecycleNotFoundError)
  })
})

describe('replaceMediaContent', () => {
  const meta = { wrappedKey: 'w', noncePrefix: 'n', chunkSize: 65536, plaintextSize: 3, gen: 1 }
  async function seedMedia() {
    await put('.media/m1.png', Buffer.from([1, 2, 3]))
    await writeMediaJson(dir, {
      version: 1,
      entries: [{ id: 'm1', name: 'pic.png', filename: 'm1.png', type: 'image/png', size: 3, uploadedAt: 'x' }],
    })
  }

  test('swaps bytes and attaches encryption metadata, keeping id, filename and name', async () => {
    await seedMedia()
    const cipher = Buffer.from([9, 9, 9, 9, 9])
    const entry = await replaceMediaContent(dir, 'm1', cipher, meta)

    expect(entry).toMatchObject({ id: 'm1', filename: 'm1.png', name: 'pic.png', size: 5, encryption: meta })
    expect(await fs.readFile(path.join(dir, '.media', 'm1.png'))).toEqual(cipher)
    expect((await readMediaJson(dir)).entries[0].encryption).toEqual(meta)
  })

  test('omitting encryption stores plaintext and removes the field', async () => {
    await seedMedia()
    await replaceMediaContent(dir, 'm1', Buffer.from([9, 9]), meta)
    await replaceMediaContent(dir, 'm1', Buffer.from([1, 2, 3]), undefined)

    const [entry] = (await readMediaJson(dir)).entries
    expect(entry.encryption).toBeUndefined()
    expect(entry.size).toBe(3)
    expect(await fs.readFile(path.join(dir, '.media', 'm1.png'))).toEqual(Buffer.from([1, 2, 3]))
  })

  test('returns undefined for an unknown id and leaves no temp file', async () => {
    await seedMedia()
    expect(await replaceMediaContent(dir, 'nope', Buffer.from([1]), undefined)).toBeUndefined()
    expect((await fs.readdir(path.join(dir, '.media'))).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })
})
