/**
 * tinker-api — programmatic access to a tinker-note vault.
 *
 * This is the library counterpart to `tinker-cli.ts`: same auth (per-request
 * short-lived EdDSA JWT assertion signed with an Ed25519 private key) and same
 * REST calls, but as a throwing async API instead of a stdin/stdout CLI. It
 * never reads env vars, prompts, or touches `process.exit` — callers supply a
 * fully-resolved `Config` and get back plain data or a thrown `TinkerApiError`
 * / `TinkerConfigError`.
 *
 * Import path: `@msareen/tinker-cli/api` (separate from the CLI's default
 * export, which remains the `tinker-cli` binary).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Thrown when the server responds with a non-ok HTTP status. */
export class TinkerApiError extends Error {
  readonly status: number
  readonly body: unknown
  constructor(message: string, status: number, body?: unknown) {
    super(message)
    this.name = 'TinkerApiError'
    this.status = status
    this.body = body
  }
}

/** Thrown when config is missing/invalid (env vars, private key, etc). */
export class TinkerConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TinkerConfigError'
  }
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export interface Config {
  apiUrl: string
  email: string
  keyId: string
  privateKey: string // PEM
}

export function parseEnvFile(file: string): Record<string, string> {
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

/**
 * Loads config from `process.env` (preferred) falling back to a
 * `.tinker-cli.env` file (default: `<cwd>/.tinker-cli.env`, override via
 * `opts.envFile` / `opts.cwd`). Throws `TinkerConfigError` if anything
 * required is missing or the private key can't be resolved.
 */
export function loadConfigFromEnv(opts?: { cwd?: string; envFile?: string }): Config {
  const cwd = opts?.cwd ?? process.cwd()
  const envFile = opts?.envFile ?? path.resolve(cwd, '.tinker-cli.env')
  const fileVars = parseEnvFile(envFile)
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
    throw new TinkerConfigError(
      `Missing config: ${missing.join(', ')}.\n` +
        `Set them in the environment or in ./.tinker-cli.env (see .tinker-cli.env.example).`
    )
  }

  // TINKER_PRIVATE_KEY may be inline PEM or a path to a .pem file.
  if (privateKey && !privateKey.includes('BEGIN')) {
    try {
      privateKey = fs.readFileSync(path.resolve(privateKey), 'utf-8')
    } catch {
      throw new TinkerConfigError(
        `TINKER_PRIVATE_KEY is neither inline PEM nor a readable file path: ${privateKey}`
      )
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
// Result types (mirror server JSON response shapes verbatim)
// ---------------------------------------------------------------------------

export interface TreeNode {
  name: string
  type: 'file' | 'folder'
  path: string
  children?: TreeNode[]
  mtime?: number
}

export interface FileTreeResult {
  tree: TreeNode[]
  cachedAt: number
  pinned: string[]
  ordering: Record<string, string[]>
}

export interface FileContentResult {
  path: string
  content: string
  mtime: number
}

export interface CreateFileResult {
  ok: true
  path: string
  content: string
}

export interface UpdateFileResult {
  ok: true
  mtime: number
}

export interface OkResult {
  ok: true
}

export interface SearchMatch {
  line: number
  text: string
}

export interface SearchResultItem {
  path: string
  matches: SearchMatch[]
}

export interface SearchResult {
  results: SearchResultItem[]
}

export interface WriteResult {
  created: boolean
  body: CreateFileResult | UpdateFileResult
}

export interface WhoamiResult {
  email: string
  keyId: string
  apiUrl: string
  authenticated: true
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

interface ReqOpts {
  method?: string
  query?: Record<string, string | undefined>
  body?: unknown
}

interface RawResponse {
  status: number
  ok: boolean
  data: any
}

export interface TinkerClient {
  readonly config: Config
  listTree(): Promise<FileTreeResult>
  read(path: string): Promise<FileContentResult>
  write(path: string, content: string, opts?: { forceUpdate?: boolean }): Promise<WriteResult>
  writeWithMtime(path: string, content: string, mtime: number): Promise<UpdateFileResult>
  remove(path: string): Promise<OkResult>
  move(oldPath: string, newPath: string): Promise<OkResult>
  mkdir(path: string): Promise<OkResult>
  rmdir(path: string): Promise<OkResult>
  search(q: string): Promise<SearchResult>
  whoami(): Promise<WhoamiResult>
}

export function createClient(config: Config): TinkerClient {
  async function requestRaw(pathname: string, opts: ReqOpts = {}): Promise<RawResponse> {
    const url = new URL(config.apiUrl + pathname)
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, v)
    }
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${mintAssertion(config)}`,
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
    return { status: res.status, ok: res.ok, data }
  }

  async function request<T>(pathname: string, opts: ReqOpts = {}): Promise<T> {
    const raw = await requestRaw(pathname, opts)
    if (!raw.ok) {
      const msg = raw.data?.error || `HTTP ${raw.status}`
      throw new TinkerApiError(msg, raw.status, raw.data)
    }
    return raw.data as T
  }

  return {
    config,

    listTree: () => request<FileTreeResult>('/api/files'),

    read: (p) => request<FileContentResult>('/api/files', { query: { path: p } }),

    write: async (p, content, opts) => {
      if (opts?.forceUpdate) {
        const body = await request<UpdateFileResult>('/api/files', {
          method: 'PUT',
          body: { path: p, content },
        })
        return { created: false, body }
      }
      const raw = await requestRaw('/api/files', { method: 'POST', body: { path: p, content } })
      if (raw.status === 409) {
        const body = await request<UpdateFileResult>('/api/files', {
          method: 'PUT',
          body: { path: p, content },
        })
        return { created: false, body }
      }
      if (!raw.ok) {
        const msg = raw.data?.error || `HTTP ${raw.status}`
        throw new TinkerApiError(msg, raw.status, raw.data)
      }
      return { created: true, body: raw.data as CreateFileResult }
    },

    writeWithMtime: (p, content, mtime) =>
      request<UpdateFileResult>('/api/files', { method: 'PUT', body: { path: p, content, mtime } }),

    remove: (p) => request<OkResult>('/api/files', { method: 'DELETE', query: { path: p } }),

    move: (oldPath, newPath) =>
      request<OkResult>('/api/files/rename', { method: 'POST', body: { oldPath, newPath } }),

    mkdir: (p) => request<OkResult>('/api/folders', { method: 'POST', body: { path: p } }),

    rmdir: (p) => request<OkResult>('/api/folders', { method: 'DELETE', query: { path: p } }),

    search: (q) => request<SearchResult>('/api/search', { query: { q } }),

    whoami: async () => {
      await request('/api/files') // throws on auth failure
      return { email: config.email, keyId: config.keyId, apiUrl: config.apiUrl, authenticated: true }
    },
  }
}

// ---------------------------------------------------------------------------
// Sync — two-way sync between the vault and a local directory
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

async function uploadFile(client: TinkerClient, remotePath: string, absPath: string, mtime: number) {
  const content = fs.readFileSync(absPath, 'utf-8')
  // writeWithMtime has upsert semantics and stamps the file with the supplied
  // mtime, so it works for both new and existing remote files.
  await client.writeWithMtime(remotePath, content, mtime)
}

async function downloadFile(client: TinkerClient, remotePath: string, absPath: string, mtime: number) {
  const data = await client.read(remotePath)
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

// .sync-track — remembers which remote folder a local dir is scoped to.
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

export interface SyncAction {
  path: string // relative to localDir / relative to remoteDir scope
  remotePath: string // full path on the server (includes remoteDir prefix)
  absPath: string // local absolute path
  kind: 'download' | 'upload'
  reason: 'new' | 'updated'
  localMtime?: number
  remoteMtime?: number
}

export interface SyncPlan {
  localDir: string
  remoteDir: string // '' = whole vault
  actions: SyncAction[]
  unchanged: number
  uploadCount: number
  downloadCount: number
}

/**
 * Computes what a sync between `opts.localDir` and the vault (optionally
 * scoped to `opts.remoteDir`) would do, without touching any files. Resolves
 * the remote scope from an explicit `opts.remoteDir`, else the tracked scope
 * in `<localDir>/.sync-track`, else the whole vault — and persists that
 * resolution back to `.sync-track` (matching the CLI's existing behavior of
 * remembering scope on every run, not just dry runs).
 */
export async function planSync(
  client: TinkerClient,
  opts: { localDir: string; remoteDir?: string }
): Promise<SyncPlan> {
  const localDir = opts.localDir
  fs.mkdirSync(localDir, { recursive: true })

  const explicitRemoteDir =
    opts.remoteDir !== undefined ? opts.remoteDir.replace(/^\/+|\/+$/g, '') : undefined
  const tracked = readSyncTrack(localDir)
  const remoteDir = explicitRemoteDir ?? tracked?.remoteDir ?? ''
  if (explicitRemoteDir !== undefined) {
    writeSyncTrack(localDir, { remoteDir })
  } else if (!tracked) {
    writeSyncTrack(localDir, { remoteDir: '' })
  }

  const treeData = await client.listTree()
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

  return {
    localDir,
    remoteDir,
    actions,
    unchanged,
    uploadCount: actions.filter((a) => a.kind === 'upload').length,
    downloadCount: actions.filter((a) => a.kind === 'download').length,
  }
}

/** Applies a set of sync actions (typically from `planSync().actions`). */
export async function applySync(
  client: TinkerClient,
  actions: SyncAction[]
): Promise<{ downloaded: number; uploaded: number }> {
  for (const a of actions) {
    if (a.kind === 'download') await downloadFile(client, a.remotePath, a.absPath, a.remoteMtime!)
    else await uploadFile(client, a.remotePath, a.absPath, a.localMtime!)
  }
  return {
    downloaded: actions.filter((a) => a.kind === 'download').length,
    uploaded: actions.filter((a) => a.kind === 'upload').length,
  }
}
