import { describe, expect, test } from 'bun:test'
import { NextRequest, NextResponse } from '@/lib/http'
import { parseCookieHeader, requestHeaders, runWithRequest } from '@/lib/requestContext'

describe('NextResponse', () => {
  test('json() sets the status, body and content type; instanceof holds', async () => {
    const res = NextResponse.json({ error: 'nope' }, { status: 409 })
    expect(res).toBeInstanceOf(NextResponse)
    expect(res).toBeInstanceOf(Response)
    expect(res.status).toBe(409)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(await res.json()).toEqual({ error: 'nope' })
  })

  test('json() keeps caller headers and a caller content type', () => {
    const res = NextResponse.json({}, { headers: { 'Cache-Control': 'no-store', 'content-type': 'application/vnd.x+json' } })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-type')).toBe('application/vnd.x+json')
  })

  test('redirect() defaults to 307 and accepts a number or an init', () => {
    expect(NextResponse.redirect('http://x/y').status).toBe(307)
    expect(NextResponse.redirect(new URL('http://x/y'), 303).status).toBe(303)
    const res = NextResponse.redirect('http://x/y', { status: 302, headers: { 'x-a': '1' } })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('http://x/y')
    expect(res.headers.get('x-a')).toBe('1')
  })
})

describe('NextRequest', () => {
  test('exposes nextUrl with searchParams, pathname and search', () => {
    const req = new NextRequest(new Request('http://localhost/api/files?path=a%20b.md&x=1', { method: 'GET' }))
    expect(req.nextUrl.pathname).toBe('/api/files')
    expect(req.nextUrl.search).toBe('?path=a%20b.md&x=1')
    expect(req.nextUrl.searchParams.get('path')).toBe('a b.md')
  })

  test('wrapping a Request keeps its method, headers and body readable', async () => {
    const raw = new Request('http://localhost/api/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
      body: JSON.stringify({ a: 1 }),
    })
    const req = new NextRequest(raw)
    expect(req.method).toBe('POST')
    expect(req.headers.get('authorization')).toBe('Bearer t')
    expect(await req.json()).toEqual({ a: 1 })
  })
})

describe('request scope', () => {
  test('requestHeaders() sees the running request, also across awaits', async () => {
    const req = new Request('http://x', { headers: { authorization: 'Bearer abc' } })
    const seen = await runWithRequest(req, async () => {
      await new Promise((r) => setTimeout(r, 5))
      return (await requestHeaders()).get('authorization')
    })
    expect(seen).toBe('Bearer abc')
  })

  test('concurrent requests do not see each other', async () => {
    const make = (v: string) =>
      runWithRequest(new Request('http://x', { headers: { 'x-id': v } }), async () => {
        await new Promise((r) => setTimeout(r, Math.random() * 10))
        return (await requestHeaders()).get('x-id')
      })
    expect(await Promise.all(['a', 'b', 'c', 'd'].map(make))).toEqual(['a', 'b', 'c', 'd'])
  })

  test('outside a request the headers are empty, never a throw', async () => {
    expect((await requestHeaders()).get('authorization')).toBeNull()
  })

  test('parseCookieHeader handles encoding, quotes, duplicates and junk', () => {
    const jar = parseCookieHeader('a=1; b=%7C; c="q"; a=2; ; junk; d=%E0%A4%A')
    expect(jar.get('a')).toBe('1')
    expect(jar.get('b')).toBe('|')
    expect(jar.get('c')).toBe('q')
    expect(jar.has('junk')).toBe(false)
    expect(jar.get('d')).toBe('%E0%A4%A')
    expect(parseCookieHeader(null).size).toBe(0)
  })
})
