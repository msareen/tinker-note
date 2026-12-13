import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import {
  _resetCodesForTests,
  burnCode,
  cleanClientName,
  isAllowedRedirectUri,
  issueCode,
  peekCode,
  pkceVerifies,
  redirectUriMatches,
  resourceIsOurs,
  spendCode,
} from './core'

describe('redirect URIs', () => {
  test('allowed: https, loopback http, an app’s own scheme', () => {
    for (const ok of ['https://claude.ai/cb', 'http://localhost:8080/cb', 'http://127.0.0.1/cb', 'cursor://x/y', 'com.example.app:/cb']) {
      expect(isAllowedRedirectUri(ok)).toBe(true)
    }
  })

  test('refused: script and local-data schemes, plain http elsewhere, fragments, credentials, junk', () => {
    for (const bad of [
      'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'blob:https://x/y', 'http://example.com/cb',
      'https://a.example/cb#x', 'https://u:p@a.example/cb', '', 'nope', 42, null,
    ]) {
      expect(isAllowedRedirectUri(bad)).toBe(false)
    }
  })

  test('matching is exact, except that a loopback callback may use another port', () => {
    expect(redirectUriMatches(['https://a.example/cb'], 'https://a.example/cb')).toBe(true)
    expect(redirectUriMatches(['https://a.example/cb'], 'https://a.example/cb2')).toBe(false)
    expect(redirectUriMatches(['https://a.example/cb'], 'https://a.example/cb?x=1')).toBe(false)
    expect(redirectUriMatches(['http://127.0.0.1:1111/cb'], 'http://127.0.0.1:2222/cb')).toBe(true)
    expect(redirectUriMatches(['http://127.0.0.1:1111/cb'], 'http://127.0.0.1:2222/other')).toBe(false)
    // The port exception is for loopback only.
    expect(redirectUriMatches(['https://a.example:1/cb'], 'https://a.example:2/cb')).toBe(false)
  })
})

describe('PKCE', () => {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  test('accepts the matching verifier only', () => {
    expect(pkceVerifies(verifier, challenge)).toBe(true)
    expect(pkceVerifies(crypto.randomBytes(32).toString('base64url'), challenge)).toBe(false)
    expect(pkceVerifies('short', challenge)).toBe(false)
    expect(pkceVerifies(undefined, challenge)).toBe(false)
    // "plain" is not supported: the challenge itself is not a valid verifier for itself.
    expect(pkceVerifies(challenge, challenge)).toBe(false)
  })
})

describe('resource indicator', () => {
  test('absent, the origin, or its /mcp; nothing else', () => {
    const o = 'https://tinkernote.in'
    expect(resourceIsOurs(undefined, o)).toBe(true)
    expect(resourceIsOurs(o, o)).toBe(true)
    expect(resourceIsOurs(`${o}/mcp`, o)).toBe(true)
    expect(resourceIsOurs(`${o}/mcp/`, o)).toBe(true)
    expect(resourceIsOurs('https://evil.example/mcp', o)).toBe(false)
    expect(resourceIsOurs(`${o}/api`, o)).toBe(false)
  })
})

describe('authorization codes', () => {
  const entry = { clientId: 'c', redirectUri: 'https://a.example/cb', codeChallenge: 'x'.repeat(43), email: 'a@b.c', resource: undefined }

  test('single use: a spent code reports the grant it made, so a replay can undo it', () => {
    _resetCodesForTests()
    const code = issueCode(entry)
    expect(peekCode(code).kind).toBe('ok')
    expect(spendCode(code, 'g1')).toBe(true)
    expect(spendCode(code, 'g2')).toBe(false)
    expect(peekCode(code)).toEqual({ kind: 'replayed', grantId: 'g1' })
  })

  test('an unknown or burned code is simply invalid', () => {
    _resetCodesForTests()
    expect(peekCode('nope').kind).toBe('invalid')
    const code = issueCode(entry)
    burnCode(code)
    expect(peekCode(code).kind).toBe('invalid')
  })
})

describe('client names', () => {
  test('control and direction-override characters are stripped, length bounded, empty gets a default', () => {
    expect(cleanClientName('Claude‮\u0000 AI')).toBe('Claude AI')
    expect(cleanClientName('x'.repeat(500)).length).toBe(80)
    expect(cleanClientName('   ')).toBe('Unnamed app')
    expect(cleanClientName(42)).toBe('Unnamed app')
  })
})
