import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const SHARED = ['lib', 'components', 'hooks', 'store', 'src', 'types', 'connected-lib/src']

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const s = statSync(p)
    if (s.isDirectory()) {
      if (name === 'node_modules' || name === '__corpus__') continue
      walk(p, out)
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

describe('desktop/shared boundary', () => {
  const files = SHARED.flatMap((d) => walk(join(ROOT, d)))

  test('shared code never imports electron or anything under desktop/', () => {
    const bad: string[] = []
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      if (/from\s+['"](electron|electron-updater|electron-vite)['"]/.test(src) || /from\s+['"][^'"]*\/desktop\//.test(src) || /require\(\s*['"]electron['"]\s*\)/.test(src)) bad.push(f)
    }
    expect(bad).toEqual([])
  })

  test('shared code never reaches for the desktop bridge or desktop-only backends', () => {
    const bad: string[] = []
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      if (/tinkerDesktop|LocalFsBackend|local-media:/.test(src)) bad.push(f)
    }
    expect(bad).toEqual([])
  })

  test('the web build contains no desktop marker strings (when it has been built)', () => {
    const assets = join(ROOT, 'dist', 'assets')
    if (!existsSync(assets)) return
    const hits: string[] = []
    for (const name of readdirSync(assets)) {
      if (!name.endsWith('.js')) continue
      const src = readFileSync(join(assets, name), 'utf8')
      if (src.includes('tinkerDesktop') || src.includes('LocalFsBackend')) hits.push(name)
    }
    expect(hits).toEqual([])
  })

  test('the desktop renderer is the only place that names the bridge', () => {
    const own = walk(join(ROOT, 'desktop', 'src', 'renderer')).map((f) => readFileSync(f, 'utf8')).join('\n')
    expect(own).toContain('tinkerDesktop')
  })
})
