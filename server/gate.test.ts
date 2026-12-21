import { describe, expect, test } from 'bun:test'
import { PUBLIC_RULES, decideGate, isPublic, isUngated } from './gate'

const base = { search: '', method: 'GET', hasBearer: false, hasSession: false }

/**
 * One row per public rule in `gate.ts`. A rule that stops being public, or a
 * new accidental public path, fails here.
 */
describe('public routes (no session required)', () => {
  const rows: [string, string, string][] = [
    ['remote MCP', 'GET', '/mcp'],
    ['remote MCP', 'POST', '/mcp'],
    ['remote MCP', 'GET', '/mcp/health'],
    ['oauth discovery', 'GET', '/.well-known/oauth-protected-resource'],
    ['oauth discovery', 'GET', '/.well-known/oauth-protected-resource/mcp'],
    ['oauth discovery', 'GET', '/.well-known/oauth-authorization-server'],
    ['oauth discovery', 'OPTIONS', '/.well-known/oauth-authorization-server'],
    ['oauth register and token', 'POST', '/oauth/register'],
    ['oauth register and token', 'POST', '/oauth/token'],
    ['root', 'GET', '/'],
    ['blog pages', 'GET', '/blog'],
    ['blog pages', 'GET', '/blog/my-blog'],
    ['blog pages', 'GET', '/blog/my-blog/some/post'],
    ['discover', 'GET', '/discover'],
    ['blog list API', 'GET', '/api/blog'],
    ['blog post API', 'GET', '/api/blog/post'],
    ['share pages', 'GET', '/share/abc123'],
    ['blog media', 'GET', '/api/blog/media'],
    ['signup', 'GET', '/signup'],
    ['register', 'GET', '/register'],
    ['reset', 'GET', '/reset'],
    ['cli-auth probe', 'GET', '/api/cli-auth'],
  ]
  for (const [name, method, path] of rows) {
    test(`${method} ${path} (${name})`, () => {
      expect(isPublic(path, method)).toBe(true)
      expect(decideGate({ ...base, method, pathname: path }).kind).toBe('pass')
    })
  }

  test('every rule is exercised by a row above', () => {
    const covered = new Set(rows.map((r) => r[0]))
    for (const rule of PUBLIC_RULES) expect(covered.has(rule.name)).toBe(true)
  })
})

describe('methods matter: only GET is public on the API rows', () => {
  for (const [method, path] of [
    ['POST', '/api/blog'],
    ['PUT', '/api/blog/post'],
    ['DELETE', '/api/blog/media'],
    ['POST', '/api/cli-auth'],
  ]) {
    test(`${method} ${path} needs a session`, () => {
      expect(isPublic(path, method)).toBe(false)
      expect(decideGate({ ...base, method, pathname: path }).kind).toBe('unauthorized-json')
    })
  }
})

describe('OAuth for web connectors: only the machine endpoints are public', () => {
  test('the consent page and its API need a session, and the page keeps its query through sign-in', () => {
    const d = decideGate({ ...base, pathname: '/oauth/authorize', search: '?client_id=c&state=s' })
    expect(d.kind).toBe('redirect-login')
    const loc = (d as { location: string }).location
    expect(new URL(loc, 'http://x').searchParams.get('callbackUrl')).toBe('/oauth/authorize?client_id=c&state=s')
    expect(decideGate({ ...base, pathname: '/api/oauth/authorize', method: 'POST' }).kind).toBe('unauthorized-json')
    expect(decideGate({ ...base, pathname: '/api/oauth/grants' }).kind).toBe('unauthorized-json')
  })

  test('register and token are public (a GET only to be told 405); unknown /oauth paths are not', () => {
    expect(isPublic('/oauth/token', 'GET')).toBe(true)
    expect(isPublic('/oauth/register', 'GET')).toBe(true)
    expect(isPublic('/oauth/token', 'PUT')).toBe(false)
    expect(isPublic('/oauth/anything', 'POST')).toBe(false)
    expect(isPublic('/.well-known/security.txt', 'GET')).toBe(false)
  })
})

describe('never gated (static shell and the auth endpoints themselves)', () => {
  for (const path of [
    '/login',
    '/api/auth/csrf',
    '/api/auth/callback/credentials',
    '/api/auth/salt',
    '/assets/main-abc.js',
    '/favicon.ico',
    '/manifest.json',
    '/sw.js',
    '/registerSW.js',
    '/icons/192x192.png',
    '/workbox-123.js',
  ]) {
    test(path, () => {
      expect(isUngated(path)).toBe(true)
      expect(decideGate({ ...base, pathname: path }).kind).toBe('pass')
    })
  }
})

describe('everything else needs a session', () => {
  test('API paths answer 401 JSON', () => {
    for (const path of ['/api/files', '/api/version', '/api/vault', '/api/keys', '/api/manifest']) {
      expect(decideGate({ ...base, pathname: path }).kind).toBe('unauthorized-json')
    }
  })

  test('page paths redirect to /login with the full path+query as callbackUrl', () => {
    const d = decideGate({ ...base, pathname: '/editor', search: '' })
    expect(d).toEqual({ kind: 'redirect-login', location: '/login?callbackUrl=%2Feditor' })

    // /cli-auth carries the CLI's request in its query: it must survive the detour.
    const cli = decideGate({ ...base, pathname: '/cli-auth', search: '?pub=A&state=B&port=1234' })
    expect(cli.kind).toBe('redirect-login')
    const loc = (cli as { location: string }).location
    expect(new URL(loc, 'http://x').searchParams.get('callbackUrl')).toBe('/cli-auth?pub=A&state=B&port=1234')
  })

  test('/editor/<path> is gated like any page (and is a 404 once signed in)', () => {
    expect(decideGate({ ...base, pathname: '/editor/notes/a.md' }).kind).toBe('redirect-login')
  })

  test('a session lets everything through', () => {
    for (const path of ['/editor', '/api/files', '/cli-auth', '/pending']) {
      expect(decideGate({ ...base, pathname: path, hasSession: true }).kind).toBe('pass')
    }
  })
})

describe('bearer assertions', () => {
  test('pass the gate on /api/* (requireAuth verifies them at the route)', () => {
    expect(decideGate({ ...base, pathname: '/api/files', hasBearer: true }).kind).toBe('pass')
  })

  test('do NOT bypass the gate on a page URL', () => {
    expect(decideGate({ ...base, pathname: '/editor', hasBearer: true }).kind).toBe('redirect-login')
  })
})
