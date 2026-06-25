#!/usr/bin/env node
/**
 * Live integration tests for tinker-cli.
 *
 * Prerequisites:
 *   1. Server running: `bun run dev` (http://localhost:3000)
 *   2. CLI built:      `npm run build`   (produces dist/tinker-cli.js)
 *   3. Auth configured: .tinker-cli.env present in cli/
 *
 * Run from the cli/ directory:
 *   bun run test-live.ts
 *   node --experimental-strip-types test-live.ts   (Node ≥ 22)
 */

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.join(__dirname, 'dist', 'tinker-cli.js')
const ENV_FILE = path.join(__dirname, '.tinker-cli.env')

// Unique per-run prefix keeps tests isolated and makes concurrent runs safe.
const RUN_ID = crypto.randomBytes(4).toString('hex')
const FOLDER = `_cli-test-${RUN_ID}`

// A unique search token embedded in note bodies to make search assertions exact.
const SEARCH_TOKEN = `cli-test-search-${RUN_ID}`

// ---------------------------------------------------------------------------
// Pre-flight checks
// ---------------------------------------------------------------------------

if (!fs.existsSync(DIST)) {
  console.error('\nERROR: dist/tinker-cli.js not found — run `npm run build` first.\n')
  process.exit(1)
}
if (!fs.existsSync(ENV_FILE)) {
  console.error('\nERROR: .tinker-cli.env not found — run `tinker-cli auth` to set it up.\n')
  process.exit(1)
}

// ---------------------------------------------------------------------------
// CLI runner
// ---------------------------------------------------------------------------

interface RunResult {
  stdout: string
  stderr: string
  code: number
}

function cli(args: string[], input?: string): RunResult {
  const result = spawnSync('node', [DIST, ...args], {
    cwd: __dirname,
    input,
    encoding: 'utf-8',
    env: process.env,
    timeout: 15_000,
  })
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    code: result.status ?? 1,
  }
}

// ---------------------------------------------------------------------------
// Minimal test runner
// ---------------------------------------------------------------------------

let passed = 0
let failed = 0
const failures: string[] = []

function test(name: string, fn: () => void): void {
  try {
    fn()
    console.log(`  ✓  ${name}`)
    passed++
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.log(`  ✗  ${name}`)
    console.log(`       ${msg.split('\n').join('\n       ')}`)
    failed++
    failures.push(`${name}: ${msg}`)
  }
}

function assert(condition: boolean, msg: string): void {
  if (!condition) throw new Error(msg)
}

function assertContains(str: string, sub: string, label = ''): void {
  if (!str.includes(sub))
    throw new Error(`${label ? label + ': ' : ''}expected to contain ${JSON.stringify(sub)}\nActual:\n${str}`)
}

function assertNotContains(str: string, sub: string, label = ''): void {
  if (str.includes(sub))
    throw new Error(`${label ? label + ': ' : ''}expected NOT to contain ${JSON.stringify(sub)}\nActual:\n${str}`)
}

function assertJSON(str: string): any {
  try {
    return JSON.parse(str)
  } catch {
    throw new Error(`expected valid JSON, got:\n${str}`)
  }
}

function assertExitCode(res: RunResult, expected: number): void {
  if (res.code !== expected)
    throw new Error(`expected exit ${expected}, got ${res.code}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`)
}

// ---------------------------------------------------------------------------
// Temp file helper for --from-file tests
// ---------------------------------------------------------------------------

const TMP_DIR = os.tmpdir()
let tmpFiles: string[] = []

function makeTmpFile(content: string): string {
  const p = path.join(TMP_DIR, `tinker-test-${RUN_ID}-${tmpFiles.length}.md`)
  fs.writeFileSync(p, content)
  tmpFiles.push(p)
  return p
}

function cleanupTmpFiles(): void {
  for (const f of tmpFiles) {
    try { fs.unlinkSync(f) } catch { /* best effort */ }
  }
}

// Strip a leading YAML frontmatter block (--- ... ---) from content.
// The server auto-injects date/source frontmatter on POST when none is present;
// body round-trip tests must account for this.
function stripFrontmatter(content: string): string {
  const m = content.match(/^---\n[\s\S]*?\n---\n\n?/)
  return m ? content.slice(m[0].length) : content
}

// Recursively extract all .path values from a tree array (for ls --json assertions).
function flattenTree(nodes: any[]): string[] {
  const out: string[] = []
  for (const n of nodes ?? []) {
    if (n.path) out.push(n.path)
    if (n.children) out.push(...flattenTree(n.children))
  }
  return out
}

// ---------------------------------------------------------------------------
// Test suites
// ---------------------------------------------------------------------------

console.log(`\ntinker-cli live tests  (run ${RUN_ID})\n`)

// ── 1. Help & usage ────────────────────────────────────────────────────────
console.log('── help & usage ──')

test('help prints usage', () => {
  const r = cli(['help'])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'USAGE', 'stdout')
  assertContains(r.stdout, 'COMMANDS', 'stdout')
})

test('-h alias works', () => {
  const r = cli(['-h'])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'USAGE')
})

test('--help alias works', () => {
  const r = cli(['--help'])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'USAGE')
})

test('no args shows help', () => {
  const r = cli([])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'USAGE')
})

test('unknown command exits 2', () => {
  const r = cli(['not-a-command'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'unknown command')
})

// ── 2. Auth / whoami ───────────────────────────────────────────────────────
console.log('\n── auth / whoami ──')

test('whoami succeeds and prints email', () => {
  const r = cli(['whoami'])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'manasvi.sareen@gmail.com')
  assertContains(r.stdout, 'authenticated OK')
})

test('whoami --json returns authenticated:true', () => {
  const r = cli(['whoami', '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.authenticated === true, `authenticated not true: ${JSON.stringify(j)}`)
  assert(typeof j.email === 'string', 'email missing from JSON')
  assert(typeof j.keyId === 'string', 'keyId missing from JSON')
})

// ── 3. ls / tree ───────────────────────────────────────────────────────────
console.log('\n── ls / tree ──')

test('ls returns output', () => {
  const r = cli(['ls'])
  assertExitCode(r, 0)
  // Output may be empty if vault has no files yet — just check it doesn't error
  assert(r.stderr === '', `unexpected stderr: ${r.stderr}`)
})

test('ls --json returns tree array', () => {
  const r = cli(['ls', '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(Array.isArray(j.tree), `expected tree array, got: ${JSON.stringify(j)}`)
})

test('tree alias works', () => {
  const r = cli(['tree'])
  assertExitCode(r, 0)
  assert(r.stderr === '', `unexpected stderr: ${r.stderr}`)
})

// ── 4. mkdir ───────────────────────────────────────────────────────────────
console.log('\n── mkdir ──')

test('mkdir creates a folder', () => {
  const r = cli(['mkdir', FOLDER])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'created folder')
  assertContains(r.stdout, FOLDER)
})

test('mkdir --json returns ok:true', () => {
  const r = cli(['mkdir', `${FOLDER}/sub`, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.ok === true, `expected ok:true, got ${JSON.stringify(j)}`)
})

test('mkdir without path exits 2', () => {
  const r = cli(['mkdir'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'usage:')
})

// ── 5. write --content ─────────────────────────────────────────────────────
console.log('\n── write --content ──')

const NOTE_A = `${FOLDER}/note-a.md`
const NOTE_JSON = `${FOLDER}/note-json.md`
const NOTE_CONTENT_A = `# Note A\n\nCreated by ${SEARCH_TOKEN}\n\nSome body text here.`

test('write --content creates a note', () => {
  const r = cli(['write', NOTE_A, '--content', NOTE_CONTENT_A])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'created')
  assertContains(r.stdout, NOTE_A)
})

test('write --content on existing note auto-updates (PUT on 409)', () => {
  const r = cli(['write', NOTE_A, '--content', '# Note A updated'])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'updated')
})

test('write --update forces PUT', () => {
  const r = cli(['write', NOTE_A, '--update', '--content', '# Note A force-updated'])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'updated')
})

test('write --json returns response object', () => {
  // Use a separate note so NOTE_A's content isn't overwritten before the cat tests.
  const r = cli(['write', NOTE_JSON, '--content', '# JSON test', '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.ok === true || typeof j.path === 'string', `unexpected JSON: ${JSON.stringify(j)}`)
})

test('write without path exits 2', () => {
  const r = cli(['write'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'usage:')
})

// ── 6. write with YAML frontmatter (regression for --- bug) ────────────────
console.log('\n── write --content with YAML frontmatter (regression) ──')

const NOTE_FM = `${FOLDER}/frontmatter.md`
const FRONTMATTER_CONTENT = `---\ntitle: Frontmatter Test\ndate: 2026-01-01\ntags: [test, cli]\n---\n\n# Body\n\nThis note has frontmatter. Token: ${SEARCH_TOKEN}\n`

test('write --content with frontmatter preserves --- block', () => {
  const r = cli(['write', NOTE_FM, '--content', FRONTMATTER_CONTENT])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'created')
})

test('cat frontmatter note starts with ---', () => {
  const r = cli(['cat', NOTE_FM])
  assertExitCode(r, 0)
  assert(r.stdout.startsWith('---'), `content should start with ---, got:\n${r.stdout.slice(0, 200)}`)
  assertContains(r.stdout, 'title: Frontmatter Test')
  assertContains(r.stdout, '# Body')
})

test('frontmatter not duplicated after write', () => {
  const r = cli(['cat', NOTE_FM])
  assertExitCode(r, 0)
  // Should appear exactly once, not prepended again
  const count = (r.stdout.match(/^---/gm) ?? []).length
  assert(count === 2, `expected exactly 2 --- delimiters (open + close), got ${count}:\n${r.stdout}`)
})

// ── 7. write --from-file ───────────────────────────────────────────────────
console.log('\n── write --from-file ──')

const NOTE_FF = `${FOLDER}/from-file.md`
const FROM_FILE_CONTENT = `---\ntitle: From File\n---\n\n# Loaded from disk\n\nToken: ${SEARCH_TOKEN}\n`

test('write --from-file creates note with correct content', () => {
  const tmpFile = makeTmpFile(FROM_FILE_CONTENT)
  const r = cli(['write', NOTE_FF, '--from-file', tmpFile])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'created')
})

test('cat from-file note has correct content', () => {
  const r = cli(['cat', NOTE_FF])
  assertExitCode(r, 0)
  assertContains(r.stdout, '# Loaded from disk')
  assertContains(r.stdout, 'title: From File')
})

test('write --from-file with frontmatter preserves --- block', () => {
  const r = cli(['cat', NOTE_FF])
  assertExitCode(r, 0)
  assert(r.stdout.startsWith('---'), `content should start with ---, got:\n${r.stdout.slice(0, 200)}`)
})

// ── 8. write stdin ─────────────────────────────────────────────────────────
console.log('\n── write stdin ──')

const NOTE_STDIN = `${FOLDER}/stdin.md`
const STDIN_CONTENT = `# From stdin\n\nToken: ${SEARCH_TOKEN}\n`

test('write via stdin creates note', () => {
  const r = cli(['write', NOTE_STDIN], STDIN_CONTENT)
  assertExitCode(r, 0)
  assertContains(r.stdout, 'created')
})

test('cat stdin note has correct content', () => {
  const r = cli(['cat', NOTE_STDIN])
  assertExitCode(r, 0)
  assertContains(r.stdout, '# From stdin')
})

// ── 9. cat / read ──────────────────────────────────────────────────────────
console.log('\n── cat / read ──')

test('cat returns note content', () => {
  const r = cli(['cat', NOTE_A])
  assertExitCode(r, 0)
  // NOTE_A was last written with 'force-updated' via --update
  assertContains(r.stdout, '# Note A force-updated')
})

test('read alias works', () => {
  const r = cli(['read', NOTE_A])
  assertExitCode(r, 0)
  assertContains(r.stdout, '# Note A force-updated')
})

test('cat --json returns content field', () => {
  const r = cli(['cat', NOTE_FM, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(typeof j.content === 'string', `content field missing: ${JSON.stringify(j)}`)
  assert(typeof j.path === 'string', `path field missing: ${JSON.stringify(j)}`)
  assertContains(j.content, '# Body')
})

test('cat without path exits 2', () => {
  const r = cli(['cat'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'usage:')
})

// ── 10. ls [path] ──────────────────────────────────────────────────────────
console.log('\n── ls [path] ──')

test('ls with folder path filters output', () => {
  const r = cli(['ls', FOLDER])
  assertExitCode(r, 0)
  assertContains(r.stdout, NOTE_A)
  assertContains(r.stdout, NOTE_FM)
})

test('ls shows sub-folder', () => {
  const r = cli(['ls', FOLDER])
  assertExitCode(r, 0)
  assertContains(r.stdout, `${FOLDER}/sub`)
})

// ── 11. search ─────────────────────────────────────────────────────────────
console.log('\n── search ──')

test('search finds note by unique token', () => {
  const r = cli(['search', SEARCH_TOKEN])
  assertExitCode(r, 0)
  // Should find at least one of our test notes
  assert(
    r.stdout.includes(FOLDER) || r.stdout.includes('no matches'),
    `unexpected output: ${r.stdout}`
  )
  assertNotContains(r.stdout, 'no matches', 'search should have results')
})

test('search --json returns results array', () => {
  const r = cli(['search', SEARCH_TOKEN, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(Array.isArray(j.results), `expected results array: ${JSON.stringify(j)}`)
  assert(j.results.length > 0, `expected at least one result, got 0`)
})

test('search for nonexistent term returns no matches', () => {
  const r = cli(['search', `nonexistent-zzz-${RUN_ID}-xqz`])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'no matches')
})

test('search --json for nonexistent term returns empty array', () => {
  const r = cli(['search', `nonexistent-zzz-${RUN_ID}-xqz`, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(Array.isArray(j.results), 'expected results array')
  assert(j.results.length === 0, `expected 0 results, got ${j.results.length}`)
})

test('search without query exits 2', () => {
  const r = cli(['search'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'usage:')
})

// ── 12. mv ─────────────────────────────────────────────────────────────────
console.log('\n── mv ──')

const NOTE_A_MOVED = `${FOLDER}/note-a-moved.md`

test('mv renames a note', () => {
  const r = cli(['mv', NOTE_A, NOTE_A_MOVED])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'moved')
  assertContains(r.stdout, NOTE_A)
  assertContains(r.stdout, NOTE_A_MOVED)
})

test('cat moved note preserves content', () => {
  const r = cli(['cat', NOTE_A_MOVED])
  assertExitCode(r, 0)
  // Content should be whatever was last written before mv
  assert(r.stdout.length > 0, 'moved note should have content')
  assertContains(r.stdout, '# Note A')
})

test('mv --json returns ok:true', () => {
  const NOTE_A_MOVED2 = `${FOLDER}/note-a-moved2.md`
  const r = cli(['mv', NOTE_A_MOVED, NOTE_A_MOVED2, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.ok === true, `expected ok:true, got ${JSON.stringify(j)}`)
  // Move it back for later cleanup
  cli(['mv', NOTE_A_MOVED2, NOTE_A_MOVED])
})

test('mv without both paths exits 2', () => {
  const r = cli(['mv', 'only-one-arg'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'usage:')
})

// ── 13. rm ─────────────────────────────────────────────────────────────────
console.log('\n── rm ──')

test('rm deletes a note', () => {
  const r = cli(['rm', NOTE_A_MOVED])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'deleted')
  assertContains(r.stdout, NOTE_A_MOVED)
})

test('rm --json returns ok:true', () => {
  const r = cli(['rm', NOTE_STDIN, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.ok === true, `expected ok:true, got ${JSON.stringify(j)}`)
})

test('rm without path exits 2', () => {
  const r = cli(['rm'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'usage:')
})

// ── 14. rmdir ──────────────────────────────────────────────────────────────
console.log('\n── rmdir ──')

test('rmdir fails on non-empty folder', () => {
  // FOLDER still has note-fm and from-file inside
  const r = cli(['rmdir', FOLDER])
  assertExitCode(r, 1)
  assertContains(r.stderr, '', 'should have error output')
})

test('rmdir deletes empty sub-folder', () => {
  const r = cli(['rmdir', `${FOLDER}/sub`])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'deleted folder')
})

test('rmdir without path exits 2', () => {
  const r = cli(['rmdir'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'usage:')
})

// ── 15. Read / write / sync sanity ────────────────────────────────────────
// These tests verify that server state actually reflects each operation —
// not just that the CLI command exits 0, but that a subsequent read or
// tree listing shows the expected change.
console.log('\n── read/write/sync sanity ──')

const SYNC_NOTE = `${FOLDER}/sync-test.md`
const EXACT_CONTENT = `# Sync Test\n\nExact round-trip with token: ${SEARCH_TOKEN}\n\nThird line here.\n`

test('write then ls --json shows file exists in vault tree', () => {
  cli(['write', SYNC_NOTE, '--content', EXACT_CONTENT])
  const r = cli(['ls', FOLDER, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  const paths = flattenTree(j.tree)
  assert(paths.some(p => p.endsWith('sync-test.md')), `sync-test.md missing from tree: ${JSON.stringify(paths)}`)
})

test('cat body matches written content exactly (strips server-injected frontmatter)', () => {
  const r = cli(['cat', SYNC_NOTE])
  assertExitCode(r, 0)
  // The server auto-injects date/source frontmatter on POST when none is present.
  // Strip it so we're comparing only the body the caller wrote.
  const body = stripFrontmatter(r.stdout)
  assert(
    body.trimEnd() === EXACT_CONTENT.trimEnd(),
    `body mismatch\nExpected: ${JSON.stringify(EXACT_CONTENT)}\nGot body: ${JSON.stringify(body)}\nFull:     ${JSON.stringify(r.stdout)}`
  )
})

test('cat --json content field matches plain cat output', () => {
  const plain = cli(['cat', SYNC_NOTE])
  const json  = cli(['cat', SYNC_NOTE, '--json'])
  assertExitCode(json, 0)
  const j = assertJSON(json.stdout)
  assert(
    j.content.trimEnd() === plain.stdout.trimEnd(),
    `JSON .content doesn't match plain stdout\nJSON: ${JSON.stringify(j.content)}\nPlain: ${JSON.stringify(plain.stdout)}`
  )
})

test('overwrite then read reflects updated content, not original', () => {
  const updated = `# Sync Test v2\n\nUpdated body — no original token here.\n`
  cli(['write', SYNC_NOTE, '--update', '--content', updated])
  const r = cli(['cat', SYNC_NOTE])
  assertExitCode(r, 0)
  assertContains(r.stdout, '# Sync Test v2')
  assertNotContains(r.stdout, 'round-trip with token', 'stale original content must be gone')
})

test('rm then cat exits 1 — file gone from server', () => {
  cli(['rm', SYNC_NOTE])
  const r = cli(['cat', SYNC_NOTE])
  assertExitCode(r, 1)
})

test('rm then ls --json does not include deleted file', () => {
  const r = cli(['ls', FOLDER, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  const paths = flattenTree(j.tree)
  assert(!paths.some(p => p.endsWith('sync-test.md')), `sync-test.md still in tree after rm: ${JSON.stringify(paths)}`)
})

// mv sanity: old path gone, new path has correct content
const MV_SANITY_SRC = `${FOLDER}/mv-sanity-src.md`
const MV_SANITY_DST = `${FOLDER}/mv-sanity-dst.md`

test('write then mv: command succeeds', () => {
  cli(['write', MV_SANITY_SRC, '--content', '# MV Sanity Source'])
  const r = cli(['mv', MV_SANITY_SRC, MV_SANITY_DST])
  assertExitCode(r, 0)
})

test('cat old path after mv exits 1 — old path gone from server', () => {
  const r = cli(['cat', MV_SANITY_SRC])
  assertExitCode(r, 1)
})

test('cat new path after mv returns correct content', () => {
  const r = cli(['cat', MV_SANITY_DST])
  assertExitCode(r, 0)
  assertContains(r.stdout, '# MV Sanity Source')
})

test('ls shows new path but not old after mv', () => {
  const r = cli(['ls', FOLDER])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'mv-sanity-dst.md')
  assertNotContains(r.stdout, 'mv-sanity-src.md')
})

// ── 16. Cleanup remaining test notes then folder ────────────────────────────
console.log('\n── cleanup ──')

test('rm remaining test notes', () => {
  for (const p of [NOTE_FM, NOTE_FF, NOTE_JSON, MV_SANITY_DST]) {
    const r = cli(['rm', p])
    assertExitCode(r, 0)
  }
})

test('rmdir test folder after emptying', () => {
  const r = cli(['rmdir', FOLDER])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'deleted folder')
  assertContains(r.stdout, FOLDER)
})

// ── 16. Cleanup temp files ──────────────────────────────────────────────────
cleanupTmpFiles()

// ── Summary ─────────────────────────────────────────────────────────────────
console.log('\n' + '─'.repeat(50))
console.log(`${passed + failed} tests: ${passed} passed, ${failed} failed`)

if (failures.length) {
  console.log('\nFailed:')
  for (const f of failures) {
    console.log(`  - ${f}`)
  }
  process.exit(1)
} else {
  console.log('\nAll tests passed.')
  process.exit(0)
}
