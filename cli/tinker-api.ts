/**
 * tinker-api — programmatic access to a tinker-note vault.
 *
 * This is the library counterpart to `tinker-note-cli.ts`: same auth (per-request
 * short-lived EdDSA JWT assertion signed with an Ed25519 private key) and same
 * REST calls, but as a throwing async API instead of a stdin/stdout CLI. It
 * never reads env vars, prompts, or touches `process.exit` — callers supply a
 * fully-resolved `Config` and get back plain data or a thrown `TinkerApiError`
 * / `TinkerConfigError`.
 *
 * Import path: `@msareen/tinker-note-cli/api` (separate from the CLI's default
 * export, which remains the `tinkernote` binary).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Thrown when the server responds with a non-ok HTTP status.
 * @public
 */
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

/**
 * Thrown when config is missing/invalid (env vars, private key, etc).
 * @public
 */
export class TinkerConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TinkerConfigError'
  }
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/**
 * Fully-resolved credentials/config needed to talk to a tinker-note server.
 * @public
 */
export interface Config {
  apiUrl: string
  email: string
  keyId: string
  privateKey: string // PEM
  /**
   * Per-request timeout in milliseconds. Defaults to
   * {@link DEFAULT_TIMEOUT_MS}. Without one, a server that accepts the
   * connection but never replies hangs the process forever — which matters
   * most for unattended runs (cron, CI, sync loops).
   */
  timeoutMs?: number
}

/** Default per-request timeout: 30 seconds. @public */
export const DEFAULT_TIMEOUT_MS = 30_000

/**
 * Prefix identifying a packed tinkernote credential token.
 * @public
 */
export const TOKEN_PREFIX = 'tnk_'

/** PKCS#8 ASN.1 prefix for an Ed25519 private key; the 32-byte seed follows. */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

/**
 * Decodes a `tnk_…` token (issued by Settings → API Keys → Generate key) into
 * a fully-resolved {@link Config}. The token packs the server URL, email, key
 * id and the raw Ed25519 seed; the PKCS#8 PEM is reconstructed from the seed
 * here, so the rest of the client is unchanged.
 * @public
 * @param token - The `tnk_`-prefixed token string.
 * @throws {TinkerConfigError} If the token is malformed or truncated.
 */
export function decodeTinkerToken(token: string): Config {
  const trimmed = token.trim()
  if (!trimmed.startsWith(TOKEN_PREFIX)) {
    throw new TinkerConfigError(
      `API key must start with "${TOKEN_PREFIX}". Copy it from the web app: Settings \u2192 API Keys \u2192 Generate key.`
    )
  }
  let payload: { v?: number; u?: string; e?: string; k?: string; s?: string }
  try {
    const json = Buffer.from(trimmed.slice(TOKEN_PREFIX.length), 'base64url').toString('utf-8')
    payload = JSON.parse(json)
  } catch {
    throw new TinkerConfigError('API key is malformed or truncated \u2014 re-copy it from the web app.')
  }
  const { u: apiUrl, e: email, k: keyId, s: seedB64 } = payload
  if (!apiUrl || !email || !keyId || !seedB64) {
    throw new TinkerConfigError('API key is missing required fields \u2014 re-copy it from the web app.')
  }
  const seed = Buffer.from(seedB64, 'base64url')
  if (seed.length !== 32) {
    throw new TinkerConfigError('API key contains an invalid Ed25519 seed.')
  }
  let privateKey: string
  try {
    privateKey = crypto
      .createPrivateKey({
        key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
        format: 'der',
        type: 'pkcs8',
      })
      .export({ type: 'pkcs8', format: 'pem' })
      .toString()
  } catch {
    throw new TinkerConfigError('API key contains an unusable Ed25519 seed.')
  }
  return { apiUrl: apiUrl.replace(/\/+$/, ''), email, keyId, privateKey }
}

/**
 * Parses a simple `KEY=value` env file (the `.tinker-cli.env` format): one
 * assignment per line, `#` comments, optional matching quotes stripped, and
 * `\n` escapes unescaped to real newlines (for inline PEM values). Missing or
 * unreadable files yield `{}` rather than throwing.
 * @public
 * @param file - Absolute or relative path to the env file.
 * @returns A flat map of the parsed key/value pairs.
 * @example
 * ```ts
 * const vars = parseEnvFile('.tinker-cli.env')
 * vars.TINKER_EMAIL
 * ```
 */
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
 * The per-user directory tinker-cli stores its config in: `~/.tinker-cli`
 * (and `%USERPROFILE%\.tinker-cli` on Windows — `os.homedir()` already
 * resolves per-OS, so no platform branching is needed here).
 * @public
 * @param homeDir - Override for the home directory (mainly for tests); defaults to `os.homedir()`.
 */
export function defaultConfigDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, '.tinker-cli')
}

/**
 * The default config file path: `<{@link defaultConfigDir}>/config.env`.
 * @public
 * @param homeDir - Override for the home directory (mainly for tests); defaults to `os.homedir()`.
 */
export function defaultConfigFile(homeDir: string = os.homedir()): string {
  return path.join(defaultConfigDir(homeDir), 'config.env')
}

/**
 * Loads config from `TINKER_TOKEN` if set (the single packed credential from
 * Settings \u2192 API Keys), otherwise from the discrete `TINKER_API_URL` /
 * `TINKER_EMAIL` / `TINKER_KEY_ID` / `TINKER_PRIVATE_KEY` vars.
 *
 * Sources are read from `process.env` (preferred), then the default per-user
 * config file (`~/.tinker-cli/config.env`, see {@link defaultConfigFile}),
 * then — for values still missing — a legacy `./.tinker-cli.env` file in the
 * current directory (the original per-directory location, kept as a
 * fallback so existing setups keep working). Pass `opts.envFile` to read
 * from an explicit path instead (skips both defaults and the legacy
 * fallback). Throws `TinkerConfigError` if anything required is missing or
 * the private key can't be resolved.
 * @public
 * @param opts - Optional overrides for the working directory, home directory, and/or an explicit env file path.
 * @returns A fully-resolved {@link Config}.
 * @throws {TinkerConfigError} If any required var is missing or the private key can't be read.
 * @example
 * ```ts
 * const cfg = loadConfigFromEnv()
 * const client = createClient(cfg)
 * ```
 */
export function loadConfigFromEnv(opts?: { cwd?: string; envFile?: string; homeDir?: string }): Config {
  const cwd = opts?.cwd ?? process.cwd()
  const envFile = opts?.envFile ?? defaultConfigFile(opts?.homeDir)
  const legacyFile = path.resolve(cwd, '.tinker-cli.env')

  // Legacy per-directory file (lowest priority) < default config file <
  // process.env (highest, applied via `get`). An explicit opts.envFile
  // bypasses the legacy fallback entirely.
  const fileVars = opts?.envFile
    ? parseEnvFile(envFile)
    : { ...parseEnvFile(legacyFile), ...parseEnvFile(envFile) }
  const get = (k: string) => process.env[k] ?? fileVars[k]

  // Preferred: the single packed token, checked first. The four discrete
  // vars stay supported for setups predating it and for anyone assembling
  // credentials by hand.
  const token = get('TINKER_TOKEN')
  if (token) return decodeTinkerToken(token)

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
      `Missing config: TINKER_TOKEN (or ${missing.join(', ')}).\n\n` +
        `Next steps:\n` +
        `  1. Generate a key in the web app: Settings → Manage API Keys → Generate key.\n` +
        `  2. Run \`tinkernote auth\` (or \`npx @msareen/tinker-note-cli auth\` / \`bunx @msareen/tinker-note-cli auth\`\n` +
        `     if not installed globally) to interactively write ${envFile}.\n\n` +
        `Or set the vars yourself in the environment, in ${envFile},\n` +
        `or in ./.tinker-cli.env in the current directory (legacy per-directory override).`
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

/**
 * Base64url-encodes a buffer/string (RFC 4648 §5): `+`/`/` swapped for
 * `-`/`_` and `=` padding stripped, as required for JWT segments.
 * @private
 */
function base64url(buf: Buffer | string): string {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/**
 * Mints a short-lived (120s) EdDSA JWT assertion signed with the config's
 * Ed25519 private key, sent as the `Authorization: Bearer` value on every
 * request. Not exported — reissued fresh per request by {@link createClient}.
 * @private
 */
function mintAssertion(cfg: Config): string {
  const header = { alg: 'EdDSA', typ: 'JWT', kid: cfg.keyId }
  const now = Math.floor(Date.now() / 1000)
  const payload = { sub: cfg.email, iat: now, exp: now + 120, aud: 'tinkernote' }
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
  // Ed25519 (EdDSA) — one-shot sign with no separate digest algorithm.
  const signature = crypto.sign(null, Buffer.from(signingInput), cfg.privateKey)
  return `${signingInput}.${base64url(signature)}`
}

// ---------------------------------------------------------------------------
// Result types (mirror server JSON response shapes verbatim)
// ---------------------------------------------------------------------------

/** A single file or folder entry in the vault tree. @public */
export interface TreeNode {
  name: string
  type: 'file' | 'folder'
  path: string
  children?: TreeNode[]
  mtime?: number
}

/** Response shape of `GET /api/files` (no `path` query). @public */
export interface FileTreeResult {
  tree: TreeNode[]
  cachedAt: number
  pinned: string[]
  ordering: Record<string, string[]>
}

/** Response shape of `GET /api/files?path=`. @public */
export interface FileContentResult {
  path: string
  content: string
  mtime: number
}

/** Response shape of `POST /api/files` (new file created). @public */
export interface CreateFileResult {
  ok: true
  path: string
  content: string
}

/** Response shape of `PUT /api/files` (existing file updated). @public */
export interface UpdateFileResult {
  ok: true
  mtime: number
}

/** Generic success response with no extra payload. @public */
export interface OkResult {
  ok: true
}

/** One matching line from a search result. @public */
export interface SearchMatch {
  line: number
  text: string
}

/** All matches within a single file. @public */
export interface SearchResultItem {
  path: string
  matches: SearchMatch[]
}

/** Response shape of `GET /api/search`. @public */
export interface SearchResult {
  results: SearchResultItem[]
}

/** Outcome of {@link TinkerClient.write} — which HTTP verb was actually used. @public */
export interface WriteResult {
  created: boolean
  body: CreateFileResult | UpdateFileResult
}

/** Outcome of {@link TinkerClient.whoami}. @public */
export interface WhoamiResult {
  email: string
  keyId: string
  apiUrl: string
  authenticated: true
  /** The server's version, or undefined if it predates `GET /api/version`. */
  serverVersion?: string
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/** Options for the internal request helpers. @private */
interface ReqOpts {
  method?: string
  query?: Record<string, string | undefined>
  body?: unknown
}

/** Unparsed-status view of a fetch response, before ok/error handling. @private */
interface RawResponse {
  status: number
  ok: boolean
  data: any
}

/**
 * Authenticated REST client bound to one vault (one {@link Config}). Every
 * method mints a fresh short-lived JWT assertion per call and throws
 * {@link TinkerApiError} on a non-2xx response.
 * @public
 */
export interface TinkerClient {
  /** The config this client was created with. */
  readonly config: Config
  /** `GET /api/files` — the full vault tree, plus pin/ordering metadata. */
  listTree(): Promise<FileTreeResult>
  /** `GET /api/files?path=` — a single note's content and mtime. */
  read(path: string): Promise<FileContentResult>
  /**
   * Create-or-update a note. POSTs to create; on a 409 (already exists),
   * transparently retries as a PUT. Pass `{ forceUpdate: true }` to skip the
   * POST attempt and PUT directly (e.g. when you already know the file exists).
   */
  write(path: string, content: string, opts?: { forceUpdate?: boolean }): Promise<WriteResult>
  /** `PUT /api/files` with an explicit `mtime` — used by sync to stamp files with a specific timestamp. */
  writeWithMtime(path: string, content: string, mtime: number): Promise<UpdateFileResult>
  /** `DELETE /api/files?path=` — moves the note to the recycle bin. */
  remove(path: string): Promise<OkResult>
  /** `POST /api/files/rename` — rename or move a note or folder. */
  move(oldPath: string, newPath: string): Promise<OkResult>
  /** `POST /api/folders` — create a folder. */
  mkdir(path: string): Promise<OkResult>
  /** `DELETE /api/folders?path=` — delete an empty folder. */
  rmdir(path: string): Promise<OkResult>
  /** `GET /api/search?q=` — full-text + filename search across the vault. */
  search(q: string): Promise<SearchResult>
  /**
   * Verifies the configured credentials with a lightweight authenticated
   * request, and reports the server's version when it exposes one.
   */
  whoami(): Promise<WhoamiResult>
}

/**
 * Builds a {@link TinkerClient} bound to `config`. Pure factory — does no I/O
 * itself; every network call happens lazily when a client method is invoked.
 * @public
 * @param config - Resolved credentials, typically from {@link loadConfigFromEnv}.
 * @returns An authenticated client scoped to the config's vault.
 * @example
 * ```ts
 * import { createClient, loadConfigFromEnv } from '@msareen/tinker-note-cli/api'
 * const client = createClient(loadConfigFromEnv())
 * const tree = await client.listTree()
 * ```
 */
export function createClient(config: Config): TinkerClient {
  /** Low-level fetch wrapper: signs the request and returns the raw status/body. @private */
  async function requestRaw(pathname: string, opts: ReqOpts = {}): Promise<RawResponse> {
    const url = new URL(config.apiUrl + pathname)
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, v)
    }
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
    let res: Response
    try {
      res = await fetch(url, {
        method: opts.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${mintAssertion(config)}`,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      // AbortSignal.timeout rejects with a TimeoutError; surface it as a
      // request timeout rather than an opaque network failure.
      if (err instanceof Error && err.name === 'TimeoutError') {
        throw new TinkerApiError(
          `${opts.method ?? 'GET'} ${pathname} timed out after ${timeoutMs}ms`,
          408
        )
      }
      throw err
    }
    const text = await res.text()
    let data: any
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = { error: text }
    }
    return { status: res.status, ok: res.ok, data }
  }

  /** Like {@link requestRaw} but throws {@link TinkerApiError} on non-ok responses and returns parsed data. @private */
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
      let serverVersion: string | undefined
      try {
        // Cheapest authenticated endpoint; throws on auth failure.
        const data = await request<{ version?: string }>('/api/version')
        if (typeof data?.version === 'string') serverVersion = data.version
      } catch (err) {
        // A server predating /api/version: fall back to a plain authenticated
        // request so whoami still verifies the credentials, just without a
        // version to report.
        if (err instanceof TinkerApiError && err.status === 404) {
          await request('/api/files')
        } else {
          throw err
        }
      }
      return {
        email: config.email,
        keyId: config.keyId,
        apiUrl: config.apiUrl,
        authenticated: true,
        ...(serverVersion ? { serverVersion } : {}),
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Sync — two-way sync between the vault and a local directory
// ---------------------------------------------------------------------------

/** A remote file's path (relative to the vault root) and mtime, flattened out of the tree. @private */
interface RemoteFile {
  path: string
  mtime: number
}

/**
 * Recursively flattens a {@link TreeNode} tree into a flat list of files
 * (folders are descended into but not emitted themselves).
 * @private
 */
function flattenRemoteFiles(nodes: TreeNode[], out: RemoteFile[] = []): RemoteFile[] {
  for (const node of nodes) {
    if (node.type === 'file') out.push({ path: node.path, mtime: node.mtime ?? 0 })
    if (node.children?.length) flattenRemoteFiles(node.children, out)
  }
  return out
}

/** A local `.md` file discovered during a sync walk. @private */
interface LocalFile {
  relPath: string
  absPath: string
  mtime: number
}

/**
 * Recursively walks a local directory collecting `.md` files. Mirrors the
 * server's tree rules (`lib/fileSystem.ts` `buildFileTree`): only `.md`
 * files, hidden files/folders excluded, forward-slash relative paths.
 * @private
 */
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

/**
 * Uploads a local file's content to `remotePath`, stamping it with `mtime`
 * via {@link TinkerClient.writeWithMtime} (upsert semantics — works for both
 * new and existing remote files).
 * @private
 */
async function uploadFile(client: TinkerClient, remotePath: string, absPath: string, mtime: number) {
  const content = fs.readFileSync(absPath, 'utf-8')
  await client.writeWithMtime(remotePath, content, mtime)
}

/**
 * Downloads `remotePath` to `absPath` and sets its local mtime to match the
 * remote value. Writes to a sibling temp file and renames over the target so
 * a crash or Ctrl-C mid-write can never leave a truncated/empty note on disk.
 * @private
 */
async function downloadFile(client: TinkerClient, remotePath: string, absPath: string, mtime: number) {
  const data = await client.read(remotePath)
  if (typeof data?.content !== 'string') {
    // Never overwrite a local note with nothing because the response was an
    // unexpected shape.
    throw new Error(`server returned no content for ${remotePath}`)
  }
  fs.mkdirSync(path.dirname(absPath), { recursive: true })
  const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(tmpPath, data.content)
    fs.renameSync(tmpPath, absPath)
  } finally {
    // A failed rename would otherwise strand the temp file. They accumulate
    // invisibly: walkLocalMd skips them (not `.md`), so nothing ever cleans up.
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      /* best effort */
    }
  }
  const date = new Date(mtime * 1000)
  fs.utimesSync(absPath, date, date)
}

/** Contents of `<localDir>/.sync-track` — remembers which remote folder a local dir is scoped to. @private */
interface SyncTrack {
  remoteDir: string // '' = whole vault
}

/** Path to the `.sync-track` file for a given local sync directory. @private */
function syncTrackPath(localDir: string): string {
  return path.join(localDir, '.sync-track')
}

/**
 * The outcome of reading `<localDir>/.sync-track`.
 *
 * `missing` and `corrupt` are kept apart deliberately: both used to collapse
 * to "no tracked scope", which silently widened a sync scoped to one subfolder
 * back out to the whole vault — pulling the entire vault down and pushing the
 * folder's files to the vault root. A file we can't read is an error, not a
 * default.
 * @private
 */
type SyncTrackRead =
  | { status: 'ok'; track: SyncTrack }
  | { status: 'missing' }
  | { status: 'corrupt'; reason: string }

/** Reads `.sync-track` for `localDir`. @private */
function readSyncTrack(localDir: string): SyncTrackRead {
  let raw: string
  try {
    raw = fs.readFileSync(syncTrackPath(localDir), 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' }
    return { status: 'corrupt', reason: (err as Error).message }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { status: 'corrupt', reason: 'not valid JSON' }
  }
  const remoteDir = (parsed as { remoteDir?: unknown } | null)?.remoteDir
  if (typeof remoteDir !== 'string') {
    return { status: 'corrupt', reason: 'missing or non-string "remoteDir"' }
  }
  return { status: 'ok', track: { remoteDir } }
}

/** Persists the resolved remote scope to `<localDir>/.sync-track`. @private */
function writeSyncTrack(localDir: string, track: SyncTrack): void {
  fs.writeFileSync(syncTrackPath(localDir), JSON.stringify(track, null, 2) + '\n')
}

/** A single planned file transfer produced by {@link planSync}. @public */
export interface SyncAction {
  path: string // relative to localDir / relative to remoteDir scope
  remotePath: string // full path on the server (includes remoteDir prefix)
  absPath: string // local absolute path
  kind: 'download' | 'upload'
  reason: 'new' | 'updated'
  localMtime?: number
  remoteMtime?: number
}

/** Full result of {@link planSync}: every action plus summary counts. @public */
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
 * @public
 * @param client - An authenticated {@link TinkerClient}.
 * @param opts - `localDir` to sync from/to, and an optional `remoteDir` scope.
 * @returns The {@link SyncPlan} describing what would change.
 * @example
 * ```ts
 * const plan = await planSync(client, { localDir: './notes' })
 * console.log(plan.uploadCount, plan.downloadCount)
 * ```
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

  // An unreadable track file is only fatal when we would have to fall back to
  // it. An explicit --remote states the scope, so it just overwrites.
  if (tracked.status === 'corrupt' && explicitRemoteDir === undefined) {
    throw new TinkerConfigError(
      `Cannot read ${syncTrackPath(localDir)} (${tracked.reason}).\n\n` +
        `That file records which vault folder this directory syncs with.\n` +
        `Rather than guess — and risk syncing against the whole vault — restate\n` +
        `the scope explicitly:\n` +
        `  tinkernote sync ${localDir} <remote-dir>     (or -r <remote-dir>)\n` +
        `Pass "" for the whole vault; deleting the file has the same effect.`
    )
  }

  const remoteDir = explicitRemoteDir ?? (tracked.status === 'ok' ? tracked.track.remoteDir : '')
  if (explicitRemoteDir !== undefined || tracked.status !== 'ok') {
    writeSyncTrack(localDir, { remoteDir })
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

/** One action that could not be applied, with the reason. @public */
export interface SyncFailure {
  path: string
  kind: 'download' | 'upload'
  error: string
}

/** Outcome of {@link applySync}: what actually transferred, and what didn't. @public */
export interface SyncOutcome {
  downloaded: number
  uploaded: number
  failed: SyncFailure[]
}

/**
 * Applies a set of sync actions (typically from `(await planSync(...)).actions`)
 * — uploads/downloads each file and stamps its mtime to match the winning side.
 *
 * A file that fails does not abort the run: the remaining actions are still
 * attempted and the failure is collected. Otherwise one bad file strands every
 * file after it in the batch, with no record of what did or didn't transfer.
 * The returned counts are what actually succeeded, not what was planned.
 * @public
 * @param client - An authenticated {@link TinkerClient}.
 * @param actions - The actions to apply, from a {@link SyncPlan}.
 * @returns Counts of files actually transferred, plus any {@link SyncFailure}s.
 * @example
 * ```ts
 * const plan = await planSync(client, { localDir: './notes' })
 * const { downloaded, uploaded, failed } = await applySync(client, plan.actions)
 * ```
 */
export async function applySync(
  client: TinkerClient,
  actions: SyncAction[]
): Promise<SyncOutcome> {
  let downloaded = 0
  let uploaded = 0
  const failed: SyncFailure[] = []

  for (const a of actions) {
    try {
      if (a.kind === 'download') {
        await downloadFile(client, a.remotePath, a.absPath, a.remoteMtime!)
        downloaded++
      } else {
        await uploadFile(client, a.remotePath, a.absPath, a.localMtime!)
        uploaded++
      }
    } catch (err) {
      failed.push({
        path: a.path,
        kind: a.kind,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return { downloaded, uploaded, failed }
}
