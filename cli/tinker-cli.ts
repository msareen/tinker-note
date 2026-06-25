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
  whoami                    Verify auth and print the configured account
  help                      Show this help        (aliases: -h, --help)

GLOBAL FLAGS
  --json                    Emit machine-readable JSON (for scripting / LLMs)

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
