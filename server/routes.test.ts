import { describe, expect, test } from 'bun:test'
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { routes } from './routes.generated'

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) routeFiles(full, out)
    else if (name === 'route.ts') out.push(full)
  }
  return out
}

describe('route table', () => {
  test('has one entry per route.ts under server/api and server/routes (no drift)', () => {
    const root = join(import.meta.dir)
    const onDisk = [
      ...routeFiles(join(root, 'api')).map((f) => '/api/' + relative(join(root, 'api'), f).split(sep).slice(0, -1).join('/')),
      ...routeFiles(join(root, 'routes')).map((f) => '/' + relative(join(root, 'routes'), f).split(sep).slice(0, -1).join('/')),
    ].sort()
    expect(routes.map((r) => r.path).sort()).toEqual(onDisk)
  })

  test('paths are unique and every entry has at least one handler function', () => {
    const paths = routes.map((r) => r.path)
    expect(new Set(paths).size).toBe(paths.length)
    for (const r of routes) {
      const methods = Object.entries(r.handlers)
      expect(methods.length).toBeGreaterThan(0)
      for (const [, h] of methods) expect(typeof h).toBe('function')
    }
  })

  test('the contract: these routes exist with these methods', () => {
    const table = Object.fromEntries(routes.map((r) => [r.path, Object.keys(r.handlers).sort().join(',')]))
    expect(table['/api/files']).toBe('DELETE,GET,POST,PUT')
    expect(table['/api/files/rename']).toBe('POST')
    expect(table['/api/version']).toBe('GET')
    expect(table['/api/vault']).toContain('PUT')
    expect(table['/api/vault/unlock']).toBe('POST')
    expect(table['/api/manifest']).toBe('GET')
    expect(table['/api/cli-auth']).toBe('GET')
    expect(table['/api/auth/salt']).toBe('POST')
    expect(table['/share-target']).toBe('POST')
  })

  test('there are 52 routes: the 51 API handlers + /share-target (next-auth\'s catch-all is now server/auth.ts)', () => {
    expect(routes.length).toBe(52)
  })

  test('the OAuth consent and grants routes exist', () => {
    const table = Object.fromEntries(routes.map((r) => [r.path, Object.keys(r.handlers).sort().join(',')]))
    expect(table['/api/oauth/authorize']).toBe('GET,POST')
    expect(table['/api/oauth/grants']).toBe('DELETE,GET')
  })
})
