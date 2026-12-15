import { describe, expect, test } from 'bun:test'
import { TinkerApiError, type TinkerClient, type VaultResult } from './src/api'
import {
  ENCRYPTED_MEDIA_WARNING,
  formatPublish,
  formatPublishedList,
  formatRepublish,
  formatUnpublish,
  hasMediaRefs,
  isRemoteMcpRefusal,
  listPublished,
  noteTitle,
  postUrl,
  publishNote,
  republishIfPublished,
  unpublishNote,
} from './src/blog'
import { isEnvelope, type DeviceWrap } from './src/crypto'
import { VaultSession } from './src/vault'
import * as primitives from '../lib/crypto/primitives'

describe('noteTitle', () => {
  test('reads the frontmatter title, unquoted', () => {
    expect(noteTitle('---\ntitle: Hello world\ndate: x\n---\nbody')).toBe('Hello world')
    expect(noteTitle('---\r\ntitle: "Quoted: yes"\r\n---\r\nbody')).toBe('Quoted: yes')
    expect(noteTitle("﻿---\ntitle: 'single'\n---\n")).toBe('single')
  })
  test('undefined without frontmatter, without a title, or with an empty one', () => {
    expect(noteTitle('# Heading\n\ntitle: not frontmatter')).toBeUndefined()
    expect(noteTitle('---\ndate: x\n---\nbody')).toBeUndefined()
    expect(noteTitle('---\ntitle:\n---\n')).toBeUndefined()
    expect(noteTitle('---\ntitle: never closed')).toBeUndefined()
  })
})

describe('postUrl and hasMediaRefs', () => {
  test('builds the blog URL the way the blog list links it', () => {
    expect(postUrl('https://x.test/', 'my-blog', 'posts/Hello World.md')).toBe('https://x.test/blog/my-blog/posts/Hello%20World')
    expect(postUrl('https://x.test', 'b', 'a.md')).toBe('https://x.test/blog/b/a')
  })
  test('finds media:// references', () => {
    expect(hasMediaRefs('![x|w:300](media://abc.jpg)')).toBe(true)
    expect(hasMediaRefs('![x](https://e.com/a.jpg) media:// in text')).toBe(false)
  })
})

// --- fake client --------------------------------------------------------------

interface Fake {
  client: TinkerClient
  notes: Record<string, string>
  published: Set<string>
  publishes: { path: string; title?: string; content: string }[]
  unpublishes: string[]
}

function fakeClient(
  initial: Record<string, string>,
  opts: { vault?: VaultResult; x25519PrivateKey?: Buffer; published?: string[]; publishError?: Error; statusError?: Error } = {}
): Fake {
  const fake: Fake = { client: null as unknown as TinkerClient, notes: { ...initial }, published: new Set(opts.published), publishes: [], unpublishes: [] }
  fake.client = {
    config: { apiUrl: 'https://notes.test', email: 'a@b.c', keyId: 'kid-1', privateKey: '', x25519PrivateKey: opts.x25519PrivateKey },
    read: async (p: string) => {
      if (!(p in fake.notes)) throw new TinkerApiError('File not found (404)', 404)
      return { content: fake.notes[p] } as never
    },
    write: async (p: string, content: string, o?: { forceUpdate?: boolean }) => {
      const created = !o?.forceUpdate && !(p in fake.notes)
      fake.notes[p] = content
      return { created, body: {} } as never
    },
    getVault: async () => {
      if (!opts.vault) throw new TinkerApiError('no vault', 404)
      return opts.vault
    },
    publishedPaths: async () => {
      if (opts.statusError) throw opts.statusError
      return { publishedPaths: [...fake.published] }
    },
    blogConfig: async () => ({ blogName: 'my-blog' }),
    publish: async (p: string, title: string | undefined, content: string) => {
      if (opts.publishError) throw opts.publishError
      fake.publishes.push({ path: p, ...(title ? { title } : {}), content })
      fake.published.add(p)
      return { ok: true }
    },
    unpublish: async (p: string) => {
      fake.unpublishes.push(p)
      fake.published.delete(p)
      return { ok: true }
    },
  } as unknown as TinkerClient
  return fake
}

/** A device wrap made the way lib/crypto/keyring.ts does (see vault.test.ts). */
async function encryptedVault() {
  const device = primitives.generateX25519KeyPair()
  const ephemeral = primitives.generateX25519KeyPair()
  const wrapKey = await primitives.hkdfSha256(primitives.x25519SharedSecret(ephemeral.secretKey, device.publicKey), 'tnk.v1.device')
  const iv = primitives.randomBytes(12)
  const ct = await primitives.aesGcmEncrypt(wrapKey, iv, primitives.randomBytes(32))
  const wrap: DeviceWrap = { epk: primitives.toBase64Url(ephemeral.publicKey), iv: primitives.toBase64Url(iv), ct: primitives.toBase64Url(ct) }
  return { vault: { gen: 1, wraps: { devices: { 'kid-1': wrap } } } as unknown as VaultResult, devicePrivateKey: Buffer.from(device.secretKey) }
}

const remoteRefusal = () => new TinkerApiError('refused (403)', 403, { error: 'remote-mcp-not-allowed' })

// --- publishing -----------------------------------------------------------------

describe('publishNote', () => {
  test('sends the note with its frontmatter title and returns the URL', async () => {
    const fake = fakeClient({ 'posts/hi.md': '---\ntitle: Hi there\n---\nbody' })
    const r = await publishNote(new VaultSession(fake.client), '/posts/hi.md')
    expect(fake.publishes).toEqual([{ path: 'posts/hi.md', title: 'Hi there', content: '---\ntitle: Hi there\n---\nbody' }])
    expect(r).toEqual({ path: 'posts/hi.md', title: 'Hi there', url: 'https://notes.test/blog/my-blog/posts/hi', republished: false, warnings: [] })
    expect(formatPublish(r)).toBe('published posts/hi.md → https://notes.test/blog/my-blog/posts/hi')
  })

  test('an explicit title wins; no title at all is left to the server', async () => {
    const fake = fakeClient({ 'a.md': '---\ntitle: Front\n---\n', 'b.md': 'plain' })
    const s = new VaultSession(fake.client)
    await publishNote(s, 'a.md', { title: 'Given' })
    await publishNote(s, 'b.md')
    expect(fake.publishes.map((p) => p.title)).toEqual(['Given', undefined])
  })

  test('publishing again reports that the public copy was replaced', async () => {
    const fake = fakeClient({ 'a.md': 'x' }, { published: ['a.md'] })
    const r = await publishNote(new VaultSession(fake.client), 'a.md')
    expect(r.republished).toBe(true)
    expect(formatPublish(r)).toStartWith('updated the public copy of a.md → ')
  })

  test('a missing note is the server 404 and publishes nothing', async () => {
    const fake = fakeClient({})
    await expect(publishNote(new VaultSession(fake.client), 'nope.md')).rejects.toBeInstanceOf(TinkerApiError)
    expect(fake.publishes).toEqual([])
  })

  test('an encrypted note is published as decrypted text, never as an envelope', async () => {
    const { vault, devicePrivateKey } = await encryptedVault()
    const fake = fakeClient({}, { vault, x25519PrivateKey: devicePrivateKey })
    const s = new VaultSession(fake.client)
    await s.writeNote('secret.md', '---\ntitle: Secret post\n---\nhidden words')
    expect(isEnvelope(fake.notes['secret.md'])).toBe(true)

    const r = await publishNote(s, 'secret.md')
    expect(fake.publishes[0].content).toBe('---\ntitle: Secret post\n---\nhidden words')
    expect(isEnvelope(fake.publishes[0].content)).toBe(false)
    expect(r.title).toBe('Secret post')
  })

  test('warns when an encrypted vault publishes a note with attachments', async () => {
    const { vault, devicePrivateKey } = await encryptedVault()
    const fake = fakeClient({}, { vault, x25519PrivateKey: devicePrivateKey })
    const s = new VaultSession(fake.client)
    await s.writeNote('pic.md', '![a](media://x.jpg)')
    const r = await publishNote(s, 'pic.md')
    expect(r.warnings).toEqual([ENCRYPTED_MEDIA_WARNING])
    expect(formatPublish(r)).toContain(`\nwarning: ${ENCRYPTED_MEDIA_WARNING}`)
  })

  test('no warning for attachments in a plaintext vault', async () => {
    const fake = fakeClient({ 'pic.md': '![a](media://x.jpg)' })
    expect((await publishNote(new VaultSession(fake.client), 'pic.md')).warnings).toEqual([])
  })
})

describe('unpublishNote and listPublished', () => {
  test('unpublishes a published note', async () => {
    const fake = fakeClient({}, { published: ['a.md'] })
    const r = await unpublishNote(fake.client, 'a.md')
    expect(fake.unpublishes).toEqual(['a.md'])
    expect(formatUnpublish(r)).toBe('unpublished a.md')
  })

  test('leaves a note that is not published alone', async () => {
    const fake = fakeClient({})
    const r = await unpublishNote(fake.client, 'a.md')
    expect(fake.unpublishes).toEqual([])
    expect(formatUnpublish(r)).toBe('a.md is not published; nothing changed')
  })

  test('lists published notes with URLs', async () => {
    const fake = fakeClient({}, { published: ['a.md', 'posts/b.md'] })
    const l = await listPublished(fake.client)
    expect(l).toEqual({
      blogName: 'my-blog',
      blogUrl: 'https://notes.test/blog/my-blog',
      posts: [
        { path: 'a.md', url: 'https://notes.test/blog/my-blog/a' },
        { path: 'posts/b.md', url: 'https://notes.test/blog/my-blog/posts/b' },
      ],
    })
    expect(formatPublishedList(l)).toBe('2 published on https://notes.test/blog/my-blog\n  a.md → https://notes.test/blog/my-blog/a\n  posts/b.md → https://notes.test/blog/my-blog/posts/b')
    expect(formatPublishedList(await listPublished(fakeClient({}).client))).toBe('nothing is published on https://notes.test/blog/my-blog')
  })
})

describe('republishIfPublished', () => {
  test('does nothing for a note that is not published', async () => {
    const fake = fakeClient({})
    expect(await republishIfPublished(new VaultSession(fake.client), 'a.md', 'new')).toBeNull()
    expect(fake.publishes).toEqual([])
    expect(formatRepublish(null)).toBeNull()
  })

  test('sends the new plaintext for a published note', async () => {
    const fake = fakeClient({}, { published: ['a.md'] })
    const r = await republishIfPublished(new VaultSession(fake.client), 'a.md', '---\ntitle: T\n---\nnew')
    expect(fake.publishes).toEqual([{ path: 'a.md', title: 'T', content: '---\ntitle: T\n---\nnew' }])
    expect(formatRepublish(r)).toBe('also updated its public copy → https://notes.test/blog/my-blog/a')
  })

  test('stays quiet when the publish status cannot be read', async () => {
    const fake = fakeClient({}, { statusError: remoteRefusal() })
    expect(await republishIfPublished(new VaultSession(fake.client), 'a.md', 'x')).toBeNull()
  })

  test('reports, without throwing, a refresh refused through remote MCP', async () => {
    const fake = fakeClient({}, { published: ['a.md'], publishError: remoteRefusal() })
    const r = await republishIfPublished(new VaultSession(fake.client), 'a.md', 'x')
    expect(formatRepublish(r)).toContain('remote MCP cannot update its public copy')
  })

  test('reports, without throwing, any other failed refresh', async () => {
    const fake = fakeClient({}, { published: ['a.md'], publishError: new TinkerApiError('Note is too large to publish (1 MB limit) (413)', 413) })
    const r = await republishIfPublished(new VaultSession(fake.client), 'a.md', 'x')
    expect(formatRepublish(r)).toBe('warning: The note was saved, but its public copy could not be updated: Note is too large to publish (1 MB limit) (413). Publish it again.')
  })
})

describe('isRemoteMcpRefusal', () => {
  test('only a 403 remote-mcp-not-allowed counts', () => {
    expect(isRemoteMcpRefusal(remoteRefusal())).toBe(true)
    expect(isRemoteMcpRefusal(new TinkerApiError('x', 403, { error: 'session-required' }))).toBe(false)
    expect(isRemoteMcpRefusal(new Error('x'))).toBe(false)
  })
})
