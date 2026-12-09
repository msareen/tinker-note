import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import crypto from 'crypto'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { writeUsers } from './fileSystem'
import { addApiKey, findApiKeyById, revokeApiKey, touchApiKey } from './apiKeyStore'

let tmpDir: string
const originalOrganizerDir = process.env.ORGANIZER_DIR

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tn-apikeys-'))
  process.env.ORGANIZER_DIR = tmpDir
  await writeUsers([{ email: 'a@b.c', folderName: 'a', approval: 'approved' }])
})

afterEach(async () => {
  process.env.ORGANIZER_DIR = originalOrganizerDir
  await fs.rm(tmpDir, { recursive: true, force: true })
})

function key(id: string) {
  return { id, label: id, publicKey: 'pem', createdAt: new Date().toISOString(), expiresAt: null }
}

describe('apiKeyStore under concurrency', () => {
  test('lookups never miss a key while the store is being rewritten', async () => {
    await addApiKey('a@b.c', key('k0'))
    // Many writers (new keys) interleaved with many readers of k0. Before the
    // atomic write, a reader could see a truncated file and get undefined.
    const writes = Array.from({ length: 40 }, (_, i) => addApiKey('a@b.c', key(`k${i + 1}`)))
    const reads = Array.from({ length: 200 }, () => findApiKeyById('k0'))
    const found = await Promise.all(reads)
    await Promise.all(writes)
    expect(found.every((r) => r?.id === 'k0')).toBe(true)
  })

  test('concurrent adds and a revoke all survive (no lost updates)', async () => {
    await addApiKey('a@b.c', key('k0'))
    await Promise.all([
      ...Array.from({ length: 20 }, (_, i) => addApiKey('a@b.c', key(`n${i}`))),
      revokeApiKey('a@b.c', 'k0'),
      touchApiKey('k0'),
    ])
    for (let i = 0; i < 20; i++) expect(await findApiKeyById(`n${i}`)).toBeDefined()
    expect((await findApiKeyById('k0'))?.revoked).toBe(true)
    const leftovers = (await fs.readdir(tmpDir)).filter((f) => f.endsWith('.tmp'))
    expect(leftovers).toEqual([])
  })

  test('a corrupt store is never treated as empty and overwritten', async () => {
    const file = path.join(tmpDir, '.api-keys.json')
    const corrupt = '{"k0": {"id": "k0"}}\n}garbage'
    await fs.writeFile(file, corrupt)
    await expect(addApiKey('a@b.c', key('k1'))).rejects.toThrow('not valid JSON')
    expect(await findApiKeyById('k0').catch(() => 'threw')).toBe('threw')
    expect(await fs.readFile(file, 'utf-8')).toBe(corrupt)
  })

  test('touchApiKey writes at most once a minute per key', async () => {
    const id = `t-${crypto.randomUUID()}`
    await addApiKey('a@b.c', key(id))
    await touchApiKey(id)
    const first = (await findApiKeyById(id))?.lastUsedAt
    expect(first).toBeDefined()
    await new Promise((r) => setTimeout(r, 5))
    await touchApiKey(id)
    expect((await findApiKeyById(id))?.lastUsedAt).toBe(first)
  })
})
