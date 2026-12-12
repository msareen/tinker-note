import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Phase 6 boundary checks (the "CI grep"):
 *  1. Client code reaches the notes domain (`/api/files|folders|recycle|media|order|plugin-data` and `/api/app-state/recents`)
 *     only through `NotesBackend`. `lib/backend/HttpBackend.ts` (and the
 *     canonical-URL helper beside it) are the only places allowed to name those
 *     routes.
 *  2. Shared code never imports `desktop/` or `electron`.
 */
const ROOT = path.resolve(import.meta.dir, '..', '..')
const CLIENT_DIRS = ['components', 'hooks', 'store', 'src', 'lib']

/** Server-side libs that legitimately talk about these routes (error text, audit paths, docs). */
const SERVER_ONLY = new Set(
  [
    'lib/markdown.ts', 'lib/media.ts', 'lib/blog.ts', 'lib/photoNote.ts', 'lib/orderStore.ts', 'lib/recycle.ts',
    'lib/fileCache.ts', 'lib/manifest.ts', 'lib/appState.ts', 'lib/vaultScan.ts', 'lib/vaultWriteGuard.ts',
    'lib/audit.ts', 'lib/imageTranscribe.ts', 'lib/shares.ts', 'lib/fileSystem.ts', 'lib/apiAuth.ts',
    'lib/vaultStore.ts', 'lib/http.ts', 'lib/auth.ts', 'lib/passwordReset.ts', 'lib/serverVault.ts',
  ],
)

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__fixtures__') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')
const clientFiles = CLIENT_DIRS.flatMap((d) => walk(path.join(ROOT, d)))
  .filter((f) => !rel(f).startsWith('lib/backend/') && !SERVER_ONLY.has(rel(f)))

const NOTES_ROUTE = /\/api\/(files|folders|recycle|media|order|plugin-data|app-state\/(recents|plugins))\b/

function codeLines(file: string): { n: number; text: string }[] {
  let inBlock = false
  const lines: { n: number; text: string }[] = []
  fs.readFileSync(file, 'utf8').split('\n').forEach((raw, i) => {
    let line = raw
    if (inBlock) {
      const end = line.indexOf('*/')
      if (end === -1) return
      inBlock = false
      line = line.slice(end + 2)
    }
    // Strip /* ... */ opened on this line, then a trailing // comment.
    for (;;) {
      const start = line.indexOf('/*')
      if (start === -1) break
      const end = line.indexOf('*/', start + 2)
      if (end === -1) {
        inBlock = true
        line = line.slice(0, start)
        break
      }
      line = line.slice(0, start) + line.slice(end + 2)
    }
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
    lines.push({ n: i + 1, text: line })
  })
  return lines
}

describe('NotesBackend boundary', () => {
  test('no client code names the notes-domain routes (files, folders, recycle, media, order, recents) outside lib/backend', () => {
    const hits: string[] = []
    for (const file of clientFiles) {
      for (const { n, text } of codeLines(file)) {
        if (NOTES_ROUTE.test(text)) hits.push(`${rel(file)}:${n}: ${text.trim().slice(0, 100)}`)
      }
    }
    expect(hits).toEqual([])
  })

  test('the only HttpBackend-internal route names are in lib/backend/', () => {
    const http = fs.readFileSync(path.join(ROOT, 'lib/backend/HttpBackend.ts'), 'utf8')
    for (const route of ["/api/files", "/api/folders", "/api/recycle", "/api/media", "/api/order", "/api/plugin-data", "/api/app-state/plugins", "/api/app-state/recents"]) expect(http).toContain(route)
  })

  test('shared code never imports desktop/ or electron', () => {
    const hits: string[] = []
    for (const file of CLIENT_DIRS.flatMap((d) => walk(path.join(ROOT, d)))) {
      for (const { n, text } of codeLines(file)) {
        if (/(from\s+|import\s*\(|require\()\s*['"](electron|\.{0,2}\/?(?:@\/)?desktop\/)/.test(text)) hits.push(`${rel(file)}:${n}`)
      }
    }
    expect(hits).toEqual([])
  })

  test('every client-code fetch of the notes domain was moved: the scan covers real files', () => {
    expect(clientFiles.length).toBeGreaterThan(100)
    expect(clientFiles.map(rel)).toContain('hooks/useSyncLoop.ts')
    expect(clientFiles.map(rel)).toContain('lib/treeMove.ts')
  })
})
