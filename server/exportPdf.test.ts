import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createSecurityHarness, type SecurityHarness } from '@/lib/testing/securityHarness'
import { closePdfBrowser } from '@/lib/pdf'

/**
 * `POST /api/export/pdf`: who may export, the end-to-end refusal, and that a
 * crafted body can neither run script nor make the server fetch anything. The
 * rendering tests use whatever Chromium the machine has (`lib/pdf.ts`); without
 * one they check the `503 pdf-unavailable` answer the client falls back on.
 */
declare const Bun: typeof import('bun')

let h: SecurityHarness
let spy: ReturnType<typeof Bun.serve>
let spyHits: string[] = []

beforeAll(async () => {
  h = await createSecurityHarness()
  spy = Bun.serve({ port: 0, fetch: (req) => { spyHits.push(new URL(req.url).pathname); return new Response('x') } })
})

afterAll(async () => {
  await closePdfBrowser()
  spy.stop(true)
  await h.cleanup()
})

const writeVault = (access?: string) =>
  fs.writeFile(path.join(h.alice.dir, '.vault.json'), JSON.stringify({ v: 1, rev: 1, gen: 1, ...(access ? { access } : {}) }))
const removeVault = () => fs.rm(path.join(h.alice.dir, '.vault.json'), { force: true })

const exportPdf = (body: unknown, user = h.alice) => h.call('/api/export/pdf', {
  method: 'POST',
  cookie: user?.cookie,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('POST /api/export/pdf', () => {
  test('needs a signed-in user', async () => {
    const res = await h.call('/api/export/pdf', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(res.status).toBe(401)
  })

  test('a body without title and html is a 400', async () => {
    expect((await exportPdf({ title: 'x' })).status).toBe(400)
  })

  test('an end-to-end vault is refused: its plaintext never comes here', async () => {
    await writeVault() // no access field = zero-knowledge
    try {
      const res = await exportPdf({ title: 'T', html: '<p>secret</p>' })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'zero-knowledge' })
    } finally {
      await removeVault()
    }
  })

  test('renders an A4 PDF; a crafted body runs no script and fetches nothing', async () => {
    spyHits = []
    const leak = `http://127.0.0.1:${spy.port}`
    const html =
      `<p>Hello</p><script>fetch('${leak}/script')</script>` +
      `<img src="${leak}/img.png"><img src="x" onerror="fetch('${leak}/onerror')">` +
      `<link rel="stylesheet" href="${leak}/css"><iframe src="${leak}/frame"></iframe>` +
      `<p style="background:url(${leak}/bg)">styled</p><svg><image href="${leak}/svgimg"/></svg>` +
      `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`
    for (const access of [undefined, 'server-managed']) {
      if (access) await writeVault(access)
      const res = await exportPdf({ title: 'Report: Q3/Q4', html })
      if (res.status === 503) {
        expect((await res.json()).error).toBe('pdf-unavailable')
        console.warn('no Chromium on this machine: rendering not tested')
        return
      }
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('application/pdf')
      expect(res.headers.get('content-disposition')).toContain(`filename*=UTF-8''Report%20Q3%20Q4.pdf`)
      const bytes = new Uint8Array(await res.arrayBuffer())
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
    }
    await removeVault()
    expect(spyHits).toEqual([])
  }, 60_000)
})
