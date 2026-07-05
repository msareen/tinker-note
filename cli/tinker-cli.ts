#!/usr/bin/env node
/**
 * tinker-cli — headless / LLM-friendly access to a tinker-note vault.
 *
 * Auth: per invocation we mint a short-lived EdDSA JWT assertion signed with an
 * Ed25519 private key (generated in the web app's Settings → API Keys) and send
 * it as `Authorization: Bearer <jwt>`. The server stores only the matching public
 * key, so the private key never leaves this machine.
 *
 * Config (process env, or a local ./.tinker-cli.env file):
 *   TINKER_API_URL      e.g. http://localhost:3000
 *   TINKER_EMAIL        the account email the key belongs to
 *   TINKER_KEY_ID       the key id shown when you generated the key
 *   TINKER_PRIVATE_KEY  inline PEM (with \n escapes) OR a path to a .pem file
 *
 * Runtime: dependency-free, Node >= 18 (global fetch) or Bun. Published to npm
 * as a `tinker-cli` binary; in this repo run it via `bun run cli ...`.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

// ---------------------------------------------------------------------------
// Config loading
// ---------------------------------------------------------------------------

interface Config {
  apiUrl: string
  email: string
  keyId: string
  privateKey: string // PEM
}

function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf-8')
  } catch {
    return out
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq < 0) continue
    const key = trimmed.slice(0, eq).trim()
    let val = trimmed.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    val = val.replace(/\\n/g, '\n')
    out[key] = val
  }
  return out
}

function loadConfig(): Config {
  const fileVars = parseEnvFile(path.resolve(process.cwd(), '.tinker-cli.env'))
  const get = (k: string) => process.env[k] ?? fileVars[k]

  const apiUrl = get('TINKER_API_URL')
  const email = get('TINKER_EMAIL')
  const keyId = get('TINKER_KEY_ID')
  let privateKey = get('TINKER_PRIVATE_KEY')

  const missing = [
    ['TINKER_API_URL', apiUrl],
    ['TINKER_EMAIL', email],
    ['TINKER_KEY_ID', keyId],
    ['TINKER_PRIVATE_KEY', privateKey],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k)
  if (missing.length) {
    fail(
      `Missing config: ${missing.join(', ')}.\n` +
        `Set them in the environment or in ./.tinker-cli.env (see .tinker-cli.env.example).`,
      2
    )
  }

  // TINKER_PRIVATE_KEY may be inline PEM or a path to a .pem file.
  if (privateKey && !privateKey.includes('BEGIN')) {
    try {
      privateKey = fs.readFileSync(path.resolve(privateKey), 'utf-8')
    } catch {
      fail(`TINKER_PRIVATE_KEY is neither inline PEM nor a readable file path: ${privateKey}`, 2)
    }
  }

  return {
    apiUrl: apiUrl!.replace(/\/+$/, ''),
    email: email!,
    keyId: keyId!,
    privateKey: privateKey!,
  }
}

// ---------------------------------------------------------------------------
// JWT assertion
// ---------------------------------------------------------------------------

function base64url(buf: Buffer | string): string {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function mintAssertion(cfg: Config): string {
  const header = { alg: 'EdDSA', typ: 'JWT', kid: cfg.keyId }
  const now = Math.floor(Date.now() / 1000)
  const payload = { sub: cfg.email, iat: now, exp: now + 120, aud: 'tinker-cli' }
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
  // Ed25519 (EdDSA) — one-shot sign with no separate digest algorithm.
  const signature = crypto.sign(null, Buffer.from(signingInput), cfg.privateKey)
  return `${signingInput}.${base64url(signature)}`
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

let CFG: Config | null = null
function cfg(): Config {
  if (!CFG) CFG = loadConfig()
  return CFG
}

interface ReqOpts {
  method?: string
  query?: Record<string, string | undefined>
  body?: unknown
}

async function api(pathname: string, opts: ReqOpts = {}): Promise<any> {
  const c = cfg()
  const url = new URL(c.apiUrl + pathname)
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, v)
  }
  const res = await fetch(url, {
    method: opts.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${mintAssertion(c)}`,
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  })
  const text = await res.text()
  let data: any
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { error: text }
  }
  if (!res.ok) {
    const msg = data?.error || `HTTP ${res.status}`
    fail(`${msg} (${res.status})`, 1)
  }
  return data
}

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

const JSON_OUT = process.argv.includes('--json')

function fail(message: string, code: number): never {
  process.stderr.write(message + '\n')
  process.exit(code)
}

function out(human: () => void, data: unknown) {
  if (JSON_OUT) {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n')
  } else {
    human()
  }
}

interface TreeNode {
  name: string
  type: 'file' | 'folder'
  path: string
  children?: TreeNode[]
  mtime?: number
}

function printTree(nodes: TreeNode[], filter?: string, indent = '') {
  for (const node of nodes) {
    if (!filter || node.path === filter || node.path.startsWith(filter + '/') || filter.startsWith(node.path + '/') || filter === '') {
      const marker = node.type === 'folder' ? '📁' : '  '
      process.stdout.write(`${indent}${marker} ${node.path}\n`)
    }
    if (node.children?.length) {
      printTree(node.children, filter, indent + '  ')
    }
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf-8')
}

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]) {
  const positionals: string[] = []
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      if (key === 'json') continue
      const next = argv[i + 1]
      // Use a real-flag test (/^--[a-zA-Z]/) so that values starting with
      // `---` (YAML frontmatter) or negative numbers aren't mistaken for flags.
      if (next !== undefined && !/^--[a-zA-Z]/.test(next)) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    } else {
      positionals.push(a)
    }
  }
  return { positionals, flags }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const HELP = `tinker-cli — programmatic access to your tinker-note vault

USAGE
  tinker-cli <command> [args] [--json]
  (in the tinker-note repo, run it as: bun run cli <command> [args])

COMMANDS
  auth                      Interactively create ./.tinker-cli.env   (aliases: login, init)
       --file <path>          write to a different env file
  ls [path]                 List the vault tree (optionally under <path>)
  tree                      List the full vault tree
  cat <path>                Print a note's contents      (alias: read)
  write <path> [opts]       Create/update a note
       --content "<text>"     content from a string
       --from-file <file>     content from a local file
       (stdin)                content piped via stdin
       --update               force update (PUT) of an existing note
  rm <path>                 Delete a note (moves to recycle bin)
  mv <old> <new>            Rename / move a note or folder
  mkdir <path>              Create a folder
  rmdir <path>              Delete an (empty) folder
  search <query>            Full-text + filename search
  sync <local-dir> [remote-dir]   Two-way sync with a local directory (newest mtime wins)
       -l, --local <dir>       Same as the <local-dir> positional
       -r, --remote <dir>      Same as the [remote-dir] positional — scope sync to a vault
                              subfolder (default: whole vault). Remembered in
                              <local-dir>/.sync-track — omit on later runs.
       --dry-run              Show a table of planned changes without applying them
       --yes                  Skip the confirmation prompt (needed for non-interactive use)
  whoami                    Verify auth and print the configured account
  help                      Show this help        (aliases: -h, --help)

GLOBAL FLAGS
  --json                    Emit machine-readable JSON (for scripting / LLMs) — also
                             skips sync's confirmation prompt, same as --yes

CONFIG (env vars or ./.tinker-cli.env)
  TINKER_API_URL            e.g. http://localhost:3000
  TINKER_EMAIL              account email the key belongs to
  TINKER_KEY_ID             id from Settings → API Keys
  TINKER_PRIVATE_KEY        inline PEM (\\n-escaped) or a path to a .pem file

EXAMPLES
  tinker-cli ls
  tinker-cli write notes/idea.md --content "# Idea\\n\\nthoughts..."
  echo "# Daily log" | tinker-cli write journal/today.md
  tinker-cli cat notes/idea.md --json
  tinker-cli sync ~/notes work --dry-run
  tinker-cli sync -l ~/notes -r work --dry-run
`

async function cmdLs(args: string[]) {
  const { positionals } = parseArgs(args)
  const filter = positionals[0]
  const data = await api('/api/files')
  out(() => printTree(data.tree ?? [], filter), data)
}

async function cmdCat(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: cat <path>', 2)
  const data = await api('/api/files', { query: { path: p } })
  out(() => process.stdout.write((data.content ?? '') + '\n'), data)
}

async function cmdWrite(args: string[]) {
  const { positionals, flags } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: write <path> [--content <text> | --from-file <file> | (stdin)]', 2)

  let content: string
  if (typeof flags.content === 'string') {
    content = flags.content
  } else if (typeof flags['from-file'] === 'string') {
    content = fs.readFileSync(path.resolve(flags['from-file']), 'utf-8')
  } else if (!process.stdin.isTTY) {
    content = await readStdin()
  } else {
    fail('no content: pass --content, --from-file, or pipe via stdin', 2)
  }

  if (flags.update) {
    const data = await api('/api/files', { method: 'PUT', body: { path: p, content } })
    out(() => process.stdout.write(`updated ${p}\n`), data)
    return
  }

  // Try create; fall back to update if it already exists.
  const c = cfg()
  const res = await fetch(new URL(c.apiUrl + '/api/files'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${mintAssertion(c)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: p, content }),
  })
  if (res.status === 409) {
    const data = await api('/api/files', { method: 'PUT', body: { path: p, content } })
    out(() => process.stdout.write(`updated ${p}\n`), data)
    return
  }
  const text = await res.text()
  const data = text ? JSON.parse(text) : {}
  if (!res.ok) fail(`${data?.error || 'HTTP ' + res.status} (${res.status})`, 1)
  out(() => process.stdout.write(`created ${p}\n`), data)
}

async function cmdRm(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: rm <path>', 2)
  const data = await api('/api/files', { method: 'DELETE', query: { path: p } })
  out(() => process.stdout.write(`deleted ${p}\n`), data)
}

async function cmdMv(args: string[]) {
  const { positionals } = parseArgs(args)
  const [oldPath, newPath] = positionals
  if (!oldPath || !newPath) fail('usage: mv <old> <new>', 2)
  const data = await api('/api/files/rename', { method: 'POST', body: { oldPath, newPath } })
  out(() => process.stdout.write(`moved ${oldPath} -> ${newPath}\n`), data)
}

async function cmdMkdir(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: mkdir <path>', 2)
  const data = await api('/api/folders', { method: 'POST', body: { path: p } })
  out(() => process.stdout.write(`created folder ${p}\n`), data)
}

async function cmdRmdir(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: rmdir <path>', 2)
  const data = await api('/api/folders', { method: 'DELETE', query: { path: p } })
  out(() => process.stdout.write(`deleted folder ${p}\n`), data)
}

async function cmdSearch(args: string[]) {
  const { positionals } = parseArgs(args)
  const q = positionals[0]
  if (!q) fail('usage: search <query>', 2)
  const data = await api('/api/search', { query: { q } })
  out(() => {
    const results = data.results ?? []
    if (!results.length) {
      process.stdout.write('no matches\n')
      return
    }
    for (const r of results) {
      process.stdout.write(`${r.path}\n`)
      for (const m of r.matches ?? []) {
        process.stdout.write(`  ${m.line}: ${m.text}\n`)
      }
    }
  }, data)
}

// ---------------------------------------------------------------------------
// sync — two-way sync between the vault and a local directory
// ---------------------------------------------------------------------------

interface RemoteFile {
  path: string
  mtime: number
}

function flattenRemoteFiles(nodes: TreeNode[], out: RemoteFile[] = []): RemoteFile[] {
  for (const node of nodes) {
    if (node.type === 'file') out.push({ path: node.path, mtime: node.mtime ?? 0 })
    if (node.children?.length) flattenRemoteFiles(node.children, out)
  }
  return out
}

interface LocalFile {
  relPath: string
  absPath: string
  mtime: number
}

// Mirrors the server's tree rules (lib/fileSystem.ts buildFileTree): only
// `.md` files, hidden files/folders excluded, forward-slash relative paths.
function walkLocalMd(dir: string, base: string, out: LocalFile[] = []): LocalFile[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const abs = path.join(dir, entry.name)
    const rel = base ? `${base}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      walkLocalMd(abs, rel, out)
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      const stat = fs.statSync(abs)
      out.push({ relPath: rel, absPath: abs, mtime: Math.floor(stat.mtimeMs / 1000) })
    }
  }
  return out
}

async function uploadFile(remotePath: string, absPath: string, mtime: number) {
  const content = fs.readFileSync(absPath, 'utf-8')
  // PUT has upsert semantics and stamps the file with the supplied mtime, so
  // it works for both new and existing remote files.
  await api('/api/files', { method: 'PUT', body: { path: remotePath, content, mtime } })
}

async function downloadFile(remotePath: string, absPath: string, mtime: number) {
  const data = await api('/api/files', { query: { path: remotePath } })
  fs.mkdirSync(path.dirname(absPath), { recursive: true })
  // Write to a sibling temp file and rename over the target so a crash or
  // Ctrl-C mid-write can never leave a truncated/empty note on disk — the
  // rename is atomic, the partial write never becomes the real file.
  const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmpPath, data.content ?? '')
  fs.renameSync(tmpPath, absPath)
  const date = new Date(mtime * 1000)
  fs.utimesSync(absPath, date, date)
}

// ---------------------------------------------------------------------------
// sync — .sync-track: remembers which remote folder a local dir is scoped to
// ---------------------------------------------------------------------------

interface SyncTrack {
  remoteDir: string // '' = whole vault
}

function syncTrackPath(localDir: string): string {
  return path.join(localDir, '.sync-track')
}

function readSyncTrack(localDir: string): SyncTrack | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(syncTrackPath(localDir), 'utf-8'))
    return { remoteDir: typeof parsed.remoteDir === 'string' ? parsed.remoteDir : '' }
  } catch {
    return null
  }
}

function writeSyncTrack(localDir: string, track: SyncTrack): void {
  fs.writeFileSync(syncTrackPath(localDir), JSON.stringify(track, null, 2) + '\n')
}

function fmtTime(sec?: number): string {
  return sec === undefined ? '—' : new Date(sec * 1000).toISOString().replace('T', ' ').slice(0, 19)
}

interface SyncAction {
  path: string // relative to localDir / relative to remoteDir scope
  remotePath: string // full path on the server (includes remoteDir prefix)
  absPath: string // local absolute path
  kind: 'download' | 'upload'
  reason: 'new' | 'updated'
  localMtime?: number
  remoteMtime?: number
}

function formatSyncTable(actions: SyncAction[]): string {
  const header = ['ACTION', 'PATH', 'LOCAL', 'REMOTE']
  const rows = actions.map((a) => [
    `${a.kind} (${a.reason})`,
    a.path,
    fmtTime(a.localMtime),
    fmtTime(a.remoteMtime),
  ])
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cols: string[]) => cols.map((c, i) => c.padEnd(widths[i])).join('  ')
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n')
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    fail(`${question}\nRefusing to proceed without a terminal — pass --yes to confirm non-interactively.`, 2)
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise<string>((resolve) => rl.question(`${question} `, resolve))
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

async function cmdSync(args: string[]) {
  // sync-only short flags: -l/-r are rewritten to --local/--remote before the
  // shared parseArgs sees them, so they're captured as flags (not positionals)
  // without adding short-flag parsing to every other command.
  const expanded = args.map((a) => (a === '-l' ? '--local' : a === '-r' ? '--remote' : a))
  const { positionals, flags } = parseArgs(expanded)
  const localDirArg = (typeof flags.local === 'string' ? flags.local : undefined) ?? positionals[0]
  if (!localDirArg) {
    fail('usage: sync <local-dir> [remote-dir] | sync -l <local-dir> [-r <remote-dir>] [--dry-run] [--yes]', 2)
  }
  const localDir = path.resolve(localDirArg)
  fs.mkdirSync(localDir, { recursive: true })
  const dryRun = !!flags['dry-run']
  const autoYes = !!flags.yes || JSON_OUT

  // Resolve the remote scope: an explicit -r/--remote flag or positional arg
  // wins and is saved to .sync-track; otherwise fall back to the tracked
  // value, then the vault root.
  const explicitRemoteDirRaw =
    (typeof flags.remote === 'string' ? flags.remote : undefined) ?? positionals[1]
  const explicitRemoteDir =
    typeof explicitRemoteDirRaw === 'string' ? explicitRemoteDirRaw.replace(/^\/+|\/+$/g, '') : undefined
  const tracked = readSyncTrack(localDir)
  const remoteDir = explicitRemoteDir ?? tracked?.remoteDir ?? ''
  if (explicitRemoteDir !== undefined) {
    writeSyncTrack(localDir, { remoteDir })
  } else if (!tracked) {
    writeSyncTrack(localDir, { remoteDir: '' })
  }

  const treeData = await api('/api/files')
  const remotePrefix = remoteDir ? `${remoteDir}/` : ''
  const remoteMap = new Map(
    flattenRemoteFiles(treeData.tree ?? [])
      .filter((f) => !remoteDir || f.path.startsWith(remotePrefix))
      .map((f) => [remoteDir ? f.path.slice(remotePrefix.length) : f.path, f.mtime])
  )

  const localMap = new Map(walkLocalMd(localDir, '').map((f) => [f.relPath, f]))

  const allPaths = Array.from(new Set([...remoteMap.keys(), ...localMap.keys()])).sort()

  const actions: SyncAction[] = []
  let unchanged = 0

  for (const p of allPaths) {
    const remoteMtime = remoteMap.get(p)
    const local = localMap.get(p)
    const absPath = local?.absPath ?? path.join(localDir, ...p.split('/'))
    const remotePath = remoteDir ? `${remoteDir}/${p}` : p

    if (remoteMtime === undefined) {
      actions.push({ path: p, remotePath, absPath, kind: 'upload', reason: 'new', localMtime: local!.mtime })
    } else if (!local) {
      actions.push({ path: p, remotePath, absPath, kind: 'download', reason: 'new', remoteMtime })
    } else if (remoteMtime > local.mtime) {
      actions.push({ path: p, remotePath, absPath, kind: 'download', reason: 'updated', localMtime: local.mtime, remoteMtime })
    } else if (local.mtime > remoteMtime) {
      actions.push({ path: p, remotePath, absPath, kind: 'upload', reason: 'updated', localMtime: local.mtime, remoteMtime })
    } else {
      unchanged++
    }
  }

  const counts = () => ({
    downloaded: actions.filter((a) => a.kind === 'download').length,
    uploaded: actions.filter((a) => a.kind === 'upload').length,
  })

  const jsonSummary = () => ({
    localDir,
    remoteDir: remoteDir || '/',
    dryRun,
    ...counts(),
    unchanged,
    actions: actions.map((a) => ({
      path: a.path,
      action: `${a.kind} (${a.reason})`,
      localMtime: a.localMtime,
      remoteMtime: a.remoteMtime,
    })),
  })

  if (!JSON_OUT) {
    process.stdout.write(`local:  ${localDir}\nremote: ${remoteDir || '/'}\n\n`)
    if (actions.length) {
      process.stdout.write(formatSyncTable(actions) + '\n\n')
    } else {
      process.stdout.write('Nothing to sync — everything is up to date.\n')
    }
  }

  if (dryRun) {
    const { downloaded, uploaded } = counts()
    out(
      () => process.stdout.write(`[dry-run] ${downloaded} to download, ${uploaded} to upload, ${unchanged} unchanged\n`),
      jsonSummary()
    )
    return
  }

  if (actions.length && !autoYes) {
    const proceed = await confirm(`Proceed with ${actions.length} change(s)? [y/N]`)
    if (!proceed) {
      process.stdout.write('Sync cancelled.\n')
      return
    }
  }

  for (const a of actions) {
    if (a.kind === 'download') await downloadFile(a.remotePath, a.absPath, a.remoteMtime!)
    else await uploadFile(a.remotePath, a.absPath, a.localMtime!)
  }

  const { downloaded, uploaded } = counts()
  out(
    () => process.stdout.write(`${downloaded} downloaded, ${uploaded} uploaded, ${unchanged} unchanged\n`),
    jsonSummary()
  )
}

async function cmdWhoami() {
  const c = cfg()
  await api('/api/files') // throws/exits on auth failure
  out(
    () => process.stdout.write(`authenticated OK as ${c.email} (key ${c.keyId}) @ ${c.apiUrl}\n`),
    { email: c.email, keyId: c.keyId, apiUrl: c.apiUrl, authenticated: true }
  )
}

// ---------------------------------------------------------------------------
// auth — interactive setup of ./.tinker-cli.env
// ---------------------------------------------------------------------------

function envValue(val: string): string {
  // The file is line-based and parseEnvFile turns literal `\n` back into real
  // newlines on read, so collapse any real newlines to `\n` escapes (e.g. a PEM
  // default that was already parsed once). Drop embedded quotes, which the
  // simple single-pair-strip parser can't round-trip.
  return val.replace(/\r?\n/g, '\\n').replace(/"/g, '')
}

async function cmdAuth(args: string[]) {
  const { flags } = parseArgs(args)
  const target = path.resolve(
    process.cwd(),
    typeof flags.file === 'string' ? flags.file : '.tinker-cli.env'
  )

  // Pre-fill from an existing env file so re-running edits in place.
  const existing = parseEnvFile(target)
  const fileExists = fs.existsSync(target)

  // Buffer lines in a queue so none are dropped — piped input can deliver every
  // line before the next prompt registers its listener, which `rl.question`
  // sequentially would lose. We print prompts ourselves and pull from the queue.
  const rl = readline.createInterface({ input: process.stdin })
  const lineQueue: string[] = []
  const waiters: Array<(line: string) => void> = []
  let closed = false
  rl.on('line', (line) => {
    const w = waiters.shift()
    if (w) w(line)
    else lineQueue.push(line)
  })
  rl.on('close', () => {
    closed = true
    while (waiters.length) waiters.shift()!('')
  })
  const ask = (q: string): Promise<string> => {
    process.stdout.write(q)
    return new Promise((resolve) => {
      if (lineQueue.length) resolve(lineQueue.shift()!)
      else if (closed) resolve('')
      else waiters.push(resolve)
    })
  }

  // Prompt with an optional default (Enter keeps it). Returns the chosen value.
  const prompt = async (label: string, key: string, fallback = ''): Promise<string> => {
    const current = existing[key] ?? fallback
    const suffix = current ? ` [${current}]` : ''
    const answer = (await ask(`${label}${suffix}: `)).trim()
    return answer || current
  }

  process.stdout.write(
    `tinker-cli setup — configuring ${target}\n` +
      (fileExists ? `(existing values shown in [brackets]; press Enter to keep)\n` : '') +
      `Generate a key in the web app: Settings → API Keys → Generate key.\n\n`
  )

  const apiUrl = (await prompt('Server URL', 'TINKER_API_URL', 'http://localhost:3000')).replace(
    /\/+$/,
    ''
  )
  const email = await prompt('Account email', 'TINKER_EMAIL')
  const keyId = await prompt('Key id', 'TINKER_KEY_ID')

  process.stdout.write(
    `\nPrivate key — paste the inline PEM (with \\n escapes) OR a path to a .pem file.\n`
  )
  const privateKey = await prompt('Private key', 'TINKER_PRIVATE_KEY')

  rl.close()

  const missing = [
    ['Server URL', apiUrl],
    ['Account email', email],
    ['Key id', keyId],
    ['Private key', privateKey],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k)
  if (missing.length) {
    fail(`\nMissing required value(s): ${missing.join(', ')}. Nothing written.`, 2)
  }

  const body =
    `# tinker-cli configuration — generated by \`tinker-cli auth\`.\n` +
    `TINKER_API_URL="${envValue(apiUrl)}"\n` +
    `TINKER_EMAIL="${envValue(email)}"\n` +
    `TINKER_KEY_ID="${envValue(keyId)}"\n` +
    `TINKER_PRIVATE_KEY="${envValue(privateKey)}"\n`

  fs.writeFileSync(target, body, { mode: 0o600 })
  try {
    fs.chmodSync(target, 0o600)
  } catch {
    /* best effort on platforms without chmod */
  }

  process.stdout.write(`\nWrote ${target} (permissions 600).\n`)
  process.stdout.write(`Verify with: tinker-cli whoami\n`)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2).filter((a) => a !== '--json')
  const command = argv[0]
  const rest = argv.slice(1)

  switch (command) {
    case undefined:
    case 'help':
    case '-h':
    case '--help':
      process.stdout.write(HELP)
      return
    case 'ls':
    case 'tree':
      return cmdLs(rest)
    case 'cat':
    case 'read':
      return cmdCat(rest)
    case 'write':
      return cmdWrite(rest)
    case 'rm':
      return cmdRm(rest)
    case 'mv':
      return cmdMv(rest)
    case 'mkdir':
      return cmdMkdir(rest)
    case 'rmdir':
      return cmdRmdir(rest)
    case 'search':
      return cmdSearch(rest)
    case 'sync':
      return cmdSync(rest)
    case 'whoami':
      return cmdWhoami()
    case 'auth':
    case 'login':
    case 'init':
      return cmdAuth(rest)
    default:
      fail(`unknown command: ${command}\nRun "bun run cli help" for usage.`, 2)
  }
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err), 1))
