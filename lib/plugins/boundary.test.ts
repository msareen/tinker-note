import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

/**
 * A plugin reaches the app only through the `PluginContext` it is handed (`lib/plugins/types.ts`).
 * That is what lets a sandboxed runtime loader be added later without rewriting plugins, and it is
 * what keeps a plugin away from the vault: no key material, no raw backend, no Electron.
 *
 * So code that *is* a plugin may not import:
 *  - `lib/crypto/*`        (vault keys: a plugin stores through `ctx.storage`, which encrypts for it)
 *  - `lib/backend/*`, `lib/activeBackend` (the notes backend: `ctx.notes`/`ctx.storage` are the only doors)
 *  - `electron`            (renderer code reaches the shell through `window.tinkerDesktop`, owned by the host)
 *  - `desktop/`            (from shared code; the desktop app's own plugins live inside `desktop/`)
 *  - `lib/plugins/registry|storage` and `store/*` (the host's own machinery)
 *
 * Plugin code is found by where it lives: a `*Plugin.ts(x)` entry file, and the folder of a plugin
 * that has several files (the terminal). Host files that merely *support* plugins
 * (`components/plugins/*Host*`, `startPlugins`, `lib/plugins/*`) are not plugins and are not checked.
 */
const ROOT = path.resolve(import.meta.dir, '..', '..')

const PLUGIN_ENTRIES = [
  'components/plugins/explorerPlugin.tsx',
  'desktop/src/renderer/desktopPlugin.tsx',
  'desktop/src/renderer/terminal/terminalPlugin.tsx',
  'components/plugins/todo/todoPlugin.tsx',
]
const PLUGIN_DIRS = ['desktop/src/renderer/terminal', 'components/plugins/todo']

const FORBIDDEN: { name: string; test: RegExp }[] = [
  { name: 'lib/crypto', test: /^(@\/|(\.\.?\/)+)?(lib\/)?crypto(\/|$)/ },
  { name: 'lib/backend', test: /^(@\/)?lib\/(backend|activeBackend)(\/|$)/ },
  { name: 'electron', test: /^electron(\/|$)/ },
  { name: 'the registry / host machinery', test: /^(@\/)?(lib\/plugins\/(registry|storage)|store\/)/ },
]

const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

function importsOf(file: string): { n: number; spec: string }[] {
  const hits: { n: number; spec: string }[] = []
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    const m = line.match(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/)
    if (m && !line.trim().startsWith('//') && !line.trim().startsWith('*')) hits.push({ n: i + 1, spec: m[1] })
  })
  return hits
}

const pluginFiles = [...new Set([...PLUGIN_ENTRIES.map((f) => path.join(ROOT, f)), ...PLUGIN_DIRS.flatMap((d) => walk(path.join(ROOT, d)))])]

/** Resolves a relative import to a repo path so `../../lib/crypto/x` can't dodge the check. */
function normalise(file: string, spec: string): string {
  if (!spec.startsWith('.')) return spec
  return rel(path.resolve(path.dirname(file), spec))
}

describe('plugin boundary', () => {
  test('the scan covers the real plugin files', () => {
    expect(pluginFiles.length).toBeGreaterThanOrEqual(3)
    for (const f of PLUGIN_ENTRIES) expect(fs.existsSync(path.join(ROOT, f))).toBe(true)
    expect(pluginFiles.map(rel)).toContain('desktop/src/renderer/terminal/TerminalPanel.tsx')
  })

  test('plugin code imports none of the vault, backend, electron or registry internals', () => {
    const hits: string[] = []
    for (const file of pluginFiles) {
      for (const { n, spec } of importsOf(file)) {
        const target = normalise(file, spec)
        for (const rule of FORBIDDEN) if (rule.test.test(target)) hits.push(`${rel(file)}:${n} imports "${spec}" (${rule.name})`)
      }
    }
    expect(hits).toEqual([])
  })

  test('shared plugins never import desktop/', () => {
    const hits: string[] = []
    for (const file of pluginFiles.filter((f) => !rel(f).startsWith('desktop/'))) {
      for (const { n, spec } of importsOf(file)) {
        if (/(^|\/)desktop\//.test(normalise(file, spec))) hits.push(`${rel(file)}:${n} imports "${spec}"`)
      }
    }
    expect(hits).toEqual([])
  })

  test('the rules would catch a violation (self-check)', () => {
    for (const spec of ['@/lib/crypto/keyring', 'lib/crypto/primitives', '@/lib/backend/types', '@/lib/activeBackend', 'electron', '@/lib/plugins/registry', '@/lib/plugins/storage', '@/store/editorStore']) {
      expect(FORBIDDEN.some((r) => r.test.test(spec))).toBe(true)
    }
    for (const spec of ['@/lib/plugins/types', 'react', 'lucide-react', '@/src/host', './terminalStore']) {
      expect(FORBIDDEN.some((r) => r.test.test(spec))).toBe(false)
    }
  })
})
