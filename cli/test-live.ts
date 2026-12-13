#!/usr/bin/env node
/**
 * Live integration tests for tinkernote.
 *
 * Prerequisites:
 *   1. Server running: `bun run dev` (http://localhost:3000)
 *   2. CLI built:      `npm run build`   (produces dist/tinker-note-cli.js)
 *   3. Auth configured: .tinker-cli.env present in cli/ (this test always runs
 *      with cwd=cli/, so it relies on the legacy per-directory config file
 *      rather than the ~/.tinker-cli/config.env default — keeps test creds
 *      separate from a real personal config)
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
const DIST = path.join(__dirname, 'dist', 'tinker-note-cli.js')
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
  console.error('\nERROR: dist/tinker-note-cli.js not found — run `npm run build` first.\n')
  process.exit(1)
}
if (!fs.existsSync(ENV_FILE)) {
  console.error('\nERROR: .tinker-cli.env not found — run `tinkernote auth` to set it up.\n')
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

// mtimes are floored to whole seconds (see lib/fileSystem.ts), so sync's
// newer-wins comparisons need a real gap of >1s between writes to be
// deterministic — this blocks for that gap using the real clock.
function sleepSync(ms: number): void {
  spawnSync('sleep', [String(ms / 1000)])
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

console.log(`\ntinkernote live tests  (run ${RUN_ID})\n`)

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
  // Whoever the configured key belongs to: the test must not hard-code an address.
  assert(/authenticated OK as \S+@\S+/.test(r.stdout), `whoami did not name an account: ${r.stdout}`)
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

// ── 16. sync ───────────────────────────────────────────────────────────────
console.log('\n── sync ──')

const SYNC_FOLDER = `${FOLDER}/sync-cmd`
const LOCAL_SYNC_DIR = path.join(TMP_DIR, `tinker-sync-test-${RUN_ID}`)
const REMOTE_ONLY = `${SYNC_FOLDER}/remote-only.md`
const LOCAL_ONLY = `${SYNC_FOLDER}/local-only.md`
const BOTH_SIDES = `${SYNC_FOLDER}/both-sides.md`

fs.mkdirSync(LOCAL_SYNC_DIR, { recursive: true })

test('setup: write a note that will only exist remotely', () => {
  const r = cli(['write', REMOTE_ONLY, '--content', `# Remote only\n\nToken: ${SEARCH_TOKEN}`])
  assertExitCode(r, 0)
})

test('setup: write a note that both sides will share', () => {
  const r = cli(['write', BOTH_SIDES, '--content', '# Both sides v1'])
  assertExitCode(r, 0)
})

test('setup: create a local-only note', () => {
  fs.mkdirSync(path.join(LOCAL_SYNC_DIR, SYNC_FOLDER), { recursive: true })
  fs.writeFileSync(path.join(LOCAL_SYNC_DIR, LOCAL_ONLY), `# Local only\n\nToken: ${SEARCH_TOKEN}\n`)
})

test('sync --dry-run reports planned actions without changing anything', () => {
  const r = cli(['sync', LOCAL_SYNC_DIR, '--dry-run', '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.dryRun === true, `expected dryRun:true: ${JSON.stringify(j)}`)
  const paths = j.actions.map((a: any) => a.path)
  assert(paths.includes(REMOTE_ONLY), `expected ${REMOTE_ONLY} in planned actions`)
  assert(paths.includes(LOCAL_ONLY), `expected ${LOCAL_ONLY} in planned actions`)
  assert(
    !fs.existsSync(path.join(LOCAL_SYNC_DIR, REMOTE_ONLY)),
    'dry-run must not download remote-only.md'
  )
})

test('sync downloads remote-only notes and uploads local-only notes', () => {
  const r = cli(['sync', LOCAL_SYNC_DIR, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.downloaded >= 1, `expected at least 1 download: ${JSON.stringify(j)}`)
  assert(j.uploaded >= 1, `expected at least 1 upload: ${JSON.stringify(j)}`)

  const downloaded = fs.readFileSync(path.join(LOCAL_SYNC_DIR, REMOTE_ONLY), 'utf-8')
  assertContains(downloaded, '# Remote only')

  const remoteCat = cli(['cat', LOCAL_ONLY])
  assertExitCode(remoteCat, 0)
  assertContains(remoteCat.stdout, '# Local only')
})

test('re-running sync with no changes reports everything unchanged', () => {
  const r = cli(['sync', LOCAL_SYNC_DIR, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.actions.length === 0, `expected no actions, got: ${JSON.stringify(j.actions)}`)
  assert(j.unchanged >= 3, `expected at least 3 unchanged notes: ${JSON.stringify(j)}`)
})

test('local edit (newer mtime) is uploaded on next sync', () => {
  sleepSync(1200)
  const localPath = path.join(LOCAL_SYNC_DIR, BOTH_SIDES)
  fs.writeFileSync(localPath, '# Both sides v2 (local edit)\n')

  const r = cli(['sync', LOCAL_SYNC_DIR, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  const action = j.actions.find((a: any) => a.path === BOTH_SIDES)
  assert(action?.action === 'upload (updated)', `expected upload (updated), got: ${JSON.stringify(j.actions)}`)

  const remoteCat = cli(['cat', BOTH_SIDES])
  assertContains(remoteCat.stdout, 'v2 (local edit)')
})

test('remote edit (newer mtime) is downloaded on next sync', () => {
  sleepSync(1200)
  cli(['write', BOTH_SIDES, '--update', '--content', '# Both sides v3 (remote edit)'])
  const r = cli(['sync', LOCAL_SYNC_DIR, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  const action = j.actions.find((a: any) => a.path === BOTH_SIDES)
  assert(action?.action === 'download (updated)', `expected download (updated), got: ${JSON.stringify(j.actions)}`)

  const localContent = fs.readFileSync(path.join(LOCAL_SYNC_DIR, BOTH_SIDES), 'utf-8')
  assertContains(localContent, 'v3 (remote edit)')
})

// Regression: `write --content` used to mis-parse a leading `---` frontmatter
// block as a flag and drop the body (fixed in parseArgs, commit 2f55732).
// `sync` never runs through parseArgs' --content handling — uploadFile reads
// the file straight off disk and downloadFile writes the server's raw
// `content` field — so it must be immune. These tests prove that, not just
// assume it from reading the code.
const FM_UPLOAD_NOTE = `${SYNC_FOLDER}/frontmatter-upload.md`
const FM_DOWNLOAD_NOTE = `${SYNC_FOLDER}/frontmatter-download.md`
const FM_UPLOAD_CONTENT = `---\ntitle: Sync Upload\ntags: [a, b]\n---\n\n# Uploaded body\n\nToken: ${SEARCH_TOKEN}\n`
const FM_DOWNLOAD_CONTENT = `---\ntitle: Sync Download\ntags: [c, d]\n---\n\n# Downloaded body\n\nToken: ${SEARCH_TOKEN}\n`

test('regression: sync upload preserves a --- frontmatter block byte-for-byte', () => {
  fs.writeFileSync(path.join(LOCAL_SYNC_DIR, FM_UPLOAD_NOTE), FM_UPLOAD_CONTENT)
  const r = cli(['sync', LOCAL_SYNC_DIR, '--json'])
  assertExitCode(r, 0)
  const remoteCat = cli(['cat', FM_UPLOAD_NOTE])
  assertExitCode(remoteCat, 0)
  assert(
    remoteCat.stdout.trimEnd() === FM_UPLOAD_CONTENT.trimEnd(),
    `frontmatter mangled on upload\nExpected: ${JSON.stringify(FM_UPLOAD_CONTENT)}\nGot:      ${JSON.stringify(remoteCat.stdout)}`
  )
})

test('regression: sync download preserves a --- frontmatter block byte-for-byte', () => {
  assertExitCode(cli(['write', FM_DOWNLOAD_NOTE, '--content', FM_DOWNLOAD_CONTENT]), 0)
  const r = cli(['sync', LOCAL_SYNC_DIR, '--json'])
  assertExitCode(r, 0)
  const downloaded = fs.readFileSync(path.join(LOCAL_SYNC_DIR, FM_DOWNLOAD_NOTE), 'utf-8')
  assert(
    downloaded.trimEnd() === FM_DOWNLOAD_CONTENT.trimEnd(),
    `frontmatter mangled on download\nExpected: ${JSON.stringify(FM_DOWNLOAD_CONTENT)}\nGot:      ${JSON.stringify(downloaded)}`
  )
})

// ── 16b. sync — scoped remote-dir + .sync-track ────────────────────────────
console.log('\n── sync (scoped remote-dir + .sync-track) ──')

const SCOPED_REMOTE_DIR = `${FOLDER}/sync-scoped`
const SCOPED_LOCAL_DIR = path.join(TMP_DIR, `tinker-sync-scoped-${RUN_ID}`)
const SCOPED_NOTE = `${SCOPED_REMOTE_DIR}/nested/scoped-note.md`
const OUTSIDE_SCOPE_NOTE = `${FOLDER}/outside-scope.md`

test('setup: write a note inside and one outside the sync scope', () => {
  assertExitCode(cli(['write', SCOPED_NOTE, '--content', '# Scoped note']), 0)
  assertExitCode(cli(['write', OUTSIDE_SCOPE_NOTE, '--content', '# Outside scope']), 0)
})

test('sync with an explicit remote-dir only pulls files under that scope', () => {
  // Exercises the -l/-r short-flag form (equivalent to the positional form).
  const r = cli(['sync', '-l', SCOPED_LOCAL_DIR, '-r', SCOPED_REMOTE_DIR, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  const paths = j.actions.map((a: any) => a.path)
  assert(paths.includes('nested/scoped-note.md'), `expected scope-relative path, got: ${JSON.stringify(paths)}`)
  assert(!paths.some((p: string) => p.includes('outside-scope')), `outside-scope note leaked into scoped sync: ${JSON.stringify(paths)}`)
  assert(
    fs.existsSync(path.join(SCOPED_LOCAL_DIR, 'nested', 'scoped-note.md')),
    'scoped note should be downloaded without the remote-dir prefix in its local path'
  )
  assert(
    !fs.existsSync(path.join(SCOPED_LOCAL_DIR, 'outside-scope.md')),
    'note outside the scope must not be downloaded'
  )
})

test('sync accepts --local/--remote long-flag forms too', () => {
  const r = cli(['sync', '--local', SCOPED_LOCAL_DIR, '--remote', SCOPED_REMOTE_DIR, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.remoteDir === SCOPED_REMOTE_DIR, `expected scope from --remote: ${JSON.stringify(j)}`)
})

test('.sync-track records the scope for later runs', () => {
  const track = JSON.parse(fs.readFileSync(path.join(SCOPED_LOCAL_DIR, '.sync-track'), 'utf-8'))
  assert(track.remoteDir === SCOPED_REMOTE_DIR, `expected remoteDir ${SCOPED_REMOTE_DIR}, got: ${JSON.stringify(track)}`)
})

test('sync without repeating remote-dir reuses the tracked scope', () => {
  const r = cli(['sync', SCOPED_LOCAL_DIR, '--json'])
  assertExitCode(r, 0)
  const j = assertJSON(r.stdout)
  assert(j.remoteDir === SCOPED_REMOTE_DIR, `expected tracked scope reused: ${JSON.stringify(j)}`)
  assert(j.actions.length === 0, `expected no changes on repeat sync, got: ${JSON.stringify(j.actions)}`)
})

test('sync without --json/--yes in a non-interactive shell exits 2 asking for --yes', () => {
  fs.writeFileSync(path.join(SCOPED_LOCAL_DIR, 'nested', 'new-local-note.md'), '# New local note\n')
  const r = cli(['sync', SCOPED_LOCAL_DIR])
  assertExitCode(r, 2)
  assertContains(r.stderr, '--yes')
})

test('sync --yes applies changes and prints a human-readable table', () => {
  const r = cli(['sync', SCOPED_LOCAL_DIR, '--yes'])
  assertExitCode(r, 0)
  assertContains(r.stdout, 'ACTION')
  assertContains(r.stdout, 'new-local-note.md')
  assertContains(r.stdout, '1 uploaded')

  const remoteCat = cli(['cat', `${SCOPED_REMOTE_DIR}/nested/new-local-note.md`])
  assertExitCode(remoteCat, 0)
  assertContains(remoteCat.stdout, '# New local note')
})

test('sync scoped cleanup', () => {
  fs.rmSync(SCOPED_LOCAL_DIR, { recursive: true, force: true })
  for (const p of [SCOPED_NOTE, `${SCOPED_REMOTE_DIR}/nested/new-local-note.md`, OUTSIDE_SCOPE_NOTE]) {
    assertExitCode(cli(['rm', p]), 0)
  }
  assertExitCode(cli(['rmdir', `${SCOPED_REMOTE_DIR}/nested`]), 0)
  assertExitCode(cli(['rmdir', SCOPED_REMOTE_DIR]), 0)
})

test('sync without local-dir arg exits 2', () => {
  const r = cli(['sync'])
  assertExitCode(r, 2)
  assertContains(r.stderr, 'usage:')
})

test('sync cleanup: remove local temp dir', () => {
  fs.rmSync(LOCAL_SYNC_DIR, { recursive: true, force: true })
  assert(!fs.existsSync(LOCAL_SYNC_DIR), 'local sync dir should be removed')
})

test('sync cleanup: remove remote sync notes and folder', () => {
  for (const p of [REMOTE_ONLY, LOCAL_ONLY, BOTH_SIDES, FM_UPLOAD_NOTE, FM_DOWNLOAD_NOTE]) {
    const r = cli(['rm', p])
    assertExitCode(r, 0)
  }
  const r = cli(['rmdir', SYNC_FOLDER])
  assertExitCode(r, 0)
})

// ── 17. Cleanup remaining test notes then folder ────────────────────────────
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

// ── 17. Cleanup temp files ──────────────────────────────────────────────────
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
