import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  createAuthorizationUrl,
  decodeIdToken,
  exchangeCodeForProfile,
  generateCodeVerifier,
  generateState,
} from './googleOAuth'

const config = { clientId: 'cid', clientSecret: 'secret', redirectUri: 'https://app.test/api/auth/callback/google' }

function idToken(payload: object): string {
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'RS256' })}.${enc(payload)}.sig`
}

describe('googleOAuth', () => {
  test('state and verifier are random, url-safe and long enough for PKCE', () => {
    const a = generateCodeVerifier()
    expect(a).toMatch(/^[A-Za-z0-9_-]{43,128}$/)
    expect(generateCodeVerifier()).not.toBe(a)
    expect(generateState()).not.toBe(generateState())
  })

  test('authorization URL carries PKCE S256 and the requested scopes', async () => {
    const verifier = generateCodeVerifier()
    const url = await createAuthorizationUrl(config, 'st', verifier, ['openid', 'profile', 'email'])
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    const q = url.searchParams
    expect(q.get('response_type')).toBe('code')
    expect(q.get('client_id')).toBe('cid')
    expect(q.get('redirect_uri')).toBe(config.redirectUri)
    expect(q.get('state')).toBe('st')
    expect(q.get('scope')).toBe('openid profile email')
    expect(q.get('code_challenge_method')).toBe('S256')
    expect(q.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'))
  })

  test('decodeIdToken reads the payload and rejects garbage', () => {
    expect(decodeIdToken(idToken({ email: 'a@b.c', name: 'A' }))).toEqual({ email: 'a@b.c', name: 'A' })
    expect(() => decodeIdToken('nope')).toThrow()
    expect(() => decodeIdToken('a.b.c')).toThrow()
  })

  test('code exchange posts the verifier and returns the profile', async () => {
    let seen: { url: string; body: URLSearchParams } | undefined
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, body: init.body as URLSearchParams }
      return new Response(JSON.stringify({ id_token: idToken({ email: 'a@b.c', picture: 'p' }) }), { status: 200 })
    }) as unknown as typeof fetch
    const profile = await exchangeCodeForProfile(config, 'the-code', 'the-verifier', fakeFetch)
    expect(profile).toEqual({ email: 'a@b.c', picture: 'p' })
    expect(seen!.url).toBe('https://oauth2.googleapis.com/token')
    expect(seen!.body.get('grant_type')).toBe('authorization_code')
    expect(seen!.body.get('code')).toBe('the-code')
    expect(seen!.body.get('code_verifier')).toBe('the-verifier')
    expect(seen!.body.get('redirect_uri')).toBe(config.redirectUri)
    expect(seen!.body.get('client_secret')).toBe('secret')
  })

  test('a failed exchange or a missing id_token throws', async () => {
    const bad = (async () => new Response('{}', { status: 400 })) as unknown as typeof fetch
    await expect(exchangeCodeForProfile(config, 'c', 'v', bad)).rejects.toThrow()
    const noToken = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    await expect(exchangeCodeForProfile(config, 'c', 'v', noToken)).rejects.toThrow()
  })
})
