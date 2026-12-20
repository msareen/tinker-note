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
import { isNotePath } from './fileTypes'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Turns the server's machine-readable 409 codes into something a person can act
 * on. Without this, a plaintext write to an encrypted vault surfaces as a bare
 * "vault-encrypted". Unknown errors keep the server's own text.
 * @internal
 */
export function describeApiError(data: { error?: string; message?: string } | undefined, status: number): string {
  switch (data?.error) {
    case 'vault-encrypted':
      return (
        'This vault is end-to-end encrypted and this client sent plaintext. ' +
        'Use an API key created after encryption was enabled (it carries vault access), ' +
        'or upgrade the CLI to 0.6.0 or newer.'
      )
    case 'no-vault':
      return 'The server holds no vault for this account, so it refused an encrypted note. Encryption may have been disabled.'
    case 'enrollment-incomplete':
      return 'Encryption enrollment is not finished: plaintext notes remain. Finish it in the app (Settings > Vault Security).'
    case 'stale-vault':
      return "The vault's key changed (rotated, or encryption was turned off and on) since this client read it. Retry."
    default:
      // A machine-readable code plus a human sentence (e.g. remote-mcp-not-allowed):
      // the sentence is what tells the user what to do.
      if (data?.error && data.message) return `${data.message} (${data.error})`
      return data?.error || `HTTP ${status}`
  }
}

const VAULT_REFUSALS = new Set(['vault-encrypted', 'no-vault', 'enrollment-incomplete'])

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
  /**
   * Raw 32-byte X25519 private key, present only in a v2+ token (a key
   * minted after this CLI's vault-decryption support shipped, for an
   * encrypted vault). Required by every command that reads or writes note
   * *content* against an encrypted vault (`cat`, `write`, `search`, `sync`);
   * absent for a v1 token or a plaintext-vault key, in which case those
   * commands fail with a clear "regenerate your key" error rather than a
   * confusing crypto exception — see `cli/crypto.ts`.
   */
  x25519PrivateKey?: Buffer
  /**
   * Set by the remote MCP service (`tinkernote mcp --http`): every request
   * carries the `x-tinker-remote-mcp` header, and the app then accepts only a
   * `remote-mcp` key (see the app's `lib/remoteMcp.ts`).
   */
  remoteMcp?: boolean
  /** Epoch ms the token says it expires at (an OAuth access token's `exp` claim); absent = no stated expiry. */
  expiresAt?: number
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
  // `x` (v2+ only) is the raw 32-byte X25519 private key for vault
  // decryption \u2014 see the Config.x25519PrivateKey doc comment. A v1 token
  // (predates encrypted-vault support, or was minted for a plaintext vault)
  // simply has no `x` field; every other field is unchanged from v1.
  let payload: { v?: number; u?: string; e?: string; k?: string; s?: string; x?: string; exp?: number }
  try {
    const json = Buffer.from(trimmed.slice(TOKEN_PREFIX.length), 'base64url').toString('utf-8')
    payload = JSON.parse(json)
  } catch {
    throw new TinkerConfigError('API key is malformed or truncated \u2014 re-copy it from the web app.')
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new TinkerConfigError('API key is malformed or truncated — re-copy it from the web app.')
  }
  const { u: apiUrl, e: email, k: keyId, s: seedB64, x: x25519B64 } = payload
  const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0
  if (!isStr(apiUrl) || !isStr(email) || !isStr(keyId) || !isStr(seedB64) || (x25519B64 !== undefined && !isStr(x25519B64))) {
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
  let x25519PrivateKey: Buffer | undefined
  if (x25519B64) {
    x25519PrivateKey = Buffer.from(x25519B64, 'base64url')
    if (x25519PrivateKey.length !== 32) {
      throw new TinkerConfigError('API key contains an invalid X25519 private key.')
    }
  }
  const expiresAt = typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : undefined
  return { apiUrl: apiUrl.replace(/\/+$/, ''), email, keyId, privateKey, x25519PrivateKey, ...(expiresAt ? { expiresAt } : {}) }
}

/**
 * Packs credentials into a `tnk_…` token — the inverse of
 * {@link decodeTinkerToken}, in the same format the server's Settings → API
 * Keys issues (`lib/apiKeyToken.ts`, plus `x` from
 * `lib/apiKeyTokenClient.ts`). Used by the CLI's browser login, where the CLI
 * generated the keys itself and so builds its own token.
 * @public
 */
export function encodeTinkerToken(input: {
  apiUrl: string
  email: string
  keyId: string
  /** Raw 32-byte Ed25519 seed. */
  seed: Buffer
  /** Raw 32-byte X25519 private key; include it only for an encrypted vault. */
  x25519PrivateKey?: Buffer
}): string {
  const payload: Record<string, unknown> = {
    v: input.x25519PrivateKey ? 2 : 1,
    u: input.apiUrl.replace(/\/+$/, ''),
    e: input.email,
    k: input.keyId,
    s: input.seed.toString('base64url'),
  }
  if (input.x25519PrivateKey) payload.x = input.x25519PrivateKey.toString('base64url')
  return TOKEN_PREFIX + Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url')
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
  // `jti` lets a server that remembers recent ids refuse a replayed assertion.
  const payload = { sub: cfg.email, iat: now, exp: now + 120, aud: 'tinkernote', jti: crypto.randomUUID() }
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
  size?: number
}

/** Response shape of `GET /api/files` (no `path` query). @public */
export interface FileTreeResult {
  tree: TreeNode[]
  cachedAt: number
  pinned: string[]
  ordering: Record<string, string[]>
}

/** Response shape of `PUT /api/order/pin`: the full pinned list after the change. @public */
export interface PinResponse {
  ok: boolean
  pinned: string[]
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

/** `GET /api/blog/status`. */
export interface PublishedPathsResult {
  publishedPaths: string[]
}

/** One deleted note in the recycle bin (`GET /api/recycle`). */
export interface RecycleEntryResult {
  id: string
  fileName: string
  /** The folder it was deleted from ('' for the vault root). */
  fileLocation: string
  deletedAt: string
  size: number
}

/** `GET /api/recycle?id=`: a deleted note's raw content (an envelope in an encrypted vault). */
export interface RecycleContentResult {
  id: string
  fileName: string
  content: string
}

/** `POST /api/share` and `GET /api/share?path=`: the note's share token (`null` from GET when it isn't shared). */
export interface ShareTokenResult {
  token: string | null
  /** The public link, from the server's public origin (absent on an older server). */
  url?: string
}

/**
 * `GET /api/share/status`. `shares` (path + token) is newer than `sharedPaths`;
 * an older server sends only `sharedPaths`, and `listShared` then asks for each
 * token in turn.
 */
export interface SharedPathsResult {
  sharedPaths: string[]
  shares?: { path: string; token: string; url?: string }[]
}

/** `GET /api/blog/config`. `blogName` is the URL slug (`/blog/<blogName>`). */
export interface BlogConfigResult {
  blogName: string
  blogDisplayName?: string
  /** The server's public origin, for post links (absent on an older server). */
  publicOrigin?: string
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

// ---------------------------------------------------------------------------
// Vault (E2EE) — redeclared independently from the app's own types, same as
// every other response shape in this file; see this package's README on why.
// ---------------------------------------------------------------------------

/** One entry in `VaultResult['wraps']['devices']` — an X25519-wrapped copy of the Vault Key. @public */
export interface VaultDeviceWrapResult {
  alg: string
  pub: string
  epk: string
  iv: string
  ct: string
  label: string
  kind: 'browser' | 'api-key' | 'server'
  keyId?: string
  createdAt: string
  lastSeenAt?: string
}

/** Response shape of `GET /api/vault`. @public */
export interface VaultResult {
  version: number
  rev: number
  gen: number
  kdf: { alg: string; m: number; t: number; p: number; salt: string }
  kekSource: string
  enrollment: { state: string }
  wraps: {
    password: { alg: string; ct: string }
    recovery?: { alg: string; ct: string }
    devices: Record<string, VaultDeviceWrapResult>
    /** The server's copy, present only for a server-managed vault. */
    server?: VaultDeviceWrapResult
  }
  identity: { x25519Pub: string; wrappedPriv: { iv: string; ct: string } }
  /**
   * `'server-managed'` when the user lets the server unlock the vault
   * (`POST /api/vault/unlock`); absent or `'zero-knowledge'` otherwise. Absent
   * on servers that predate the mode.
   */
  access?: 'zero-knowledge' | 'server-managed'
}

/** Response of `POST /api/vault/unlock` — the raw Vault Key of a server-managed vault. @public */
export interface VaultUnlockResult {
  /** base64url, 32 bytes. Keep in memory only. */
  vk: string
  gen: number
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
  /** `POST /api/files/rename` — rename or move a note or folder. Fails with 409 if the destination exists (it never overwrites). */
  move(oldPath: string, newPath: string): Promise<OkResult>
  /**
   * `PUT /api/order` — replace a folder's manual (sidebar) order. `folderPath`
   * is `''` for the vault root; `order` lists item names (not paths). Names left
   * out fall to the end, alphabetically, so pass the folder's full listing.
   */
  setFolderOrder(folderPath: string, order: string[]): Promise<OkResult>
  /**
   * `PUT /api/order/pin` — pin or unpin a note or folder (by vault path).
   * Returns the vault's full pinned list after the change. Prefer `setPin` in
   * `pin.ts`, which checks the path exists first.
   */
  setPinned(path: string, pinned: boolean): Promise<PinResponse>
  /**
   * `POST /api/blog/publish` — publish (or refresh) a note on the user's blog.
   * `content` is the note's **plaintext**: the server stores it as a public,
   * unencrypted copy and never reads the vault file. Prefer `publishNote` in
   * `blog.ts`, which reads and decrypts the note first.
   */
  publish(path: string, title: string | undefined, content: string): Promise<OkResult>
  /** `POST /api/blog/unpublish` — remove a note's public copy and blog entry. */
  unpublish(path: string): Promise<OkResult>
  /** `GET /api/blog/status` — the vault paths currently published. */
  publishedPaths(): Promise<PublishedPathsResult>
  /** `GET /api/blog/config` — the blog's URL slug and display name. */
  blogConfig(): Promise<BlogConfigResult>
  /**
   * `POST /api/share` — make (or keep) a note's share link and (re)write its
   * public copy. `content` is the **plaintext** the link serves (the server
   * never reads the vault file); the token is unchanged if the note was already
   * shared. Prefer `shareNote` in `share.ts`, which reads and decrypts the note.
   */
  share(path: string, title: string, content: string): Promise<ShareTokenResult & { token: string }>
  /** `DELETE /api/share?path=` — revoke a note's share link (fine if it has none). */
  unshare(path: string): Promise<OkResult>
  /** `GET /api/share?path=` — the note's share token, or `null`. */
  shareToken(path: string): Promise<ShareTokenResult>
  /** `GET /api/share/status` — the vault paths that have a share link. */
  sharedPaths(): Promise<SharedPathsResult>
  /** `GET /api/recycle` — the recycle bin, newest deletion first. */
  recycleList(): Promise<{ entries: RecycleEntryResult[] }>
  /** `GET /api/recycle?id=` — a deleted note's raw content. Prefer `readDeleted` in `recycle.ts`, which decrypts it. */
  recycleRead(id: string): Promise<RecycleContentResult>
  /**
   * `POST /api/recycle/restore` — put a deleted note back where it was. With
   * `conflict: 'rename'` (the app's choice) a taken path gets a
   * `name (restored N).md`; with `'fail'` it is a `409`.
   */
  recycleRestore(id: string, conflict: 'rename' | 'fail'): Promise<{ ok: true; restoredPath: string }>
  /** `DELETE /api/recycle?id=` — delete one note from the bin for good. */
  recyclePurge(id: string): Promise<OkResult>
  /** `DELETE /api/recycle?all=1` — empty the bin; every note in it is gone for good. */
  recycleEmpty(): Promise<OkResult>
  /** `POST /api/folders` — create a folder. */
  mkdir(path: string): Promise<OkResult>
  /** `DELETE /api/folders?path=` — delete an empty folder. */
  rmdir(path: string): Promise<OkResult>
  /**
   * `GET /api/search?q=` — full-text + filename search across the vault.
   * Returns `409` for an encrypted vault (the server can't grep ciphertext);
   * `cmdSearch` falls back to a local search over decrypted content in that
   * case — see `cli/crypto.ts` and `tinker-note-cli.ts#cmdSearch`.
   */
  search(q: string): Promise<SearchResult>
  /**
   * `GET /api/vault` — the E2EE key-material record (salt, wrapped Vault
   * Key, this key's device wrap if one exists). Throws `TinkerApiError` with
   * `status: 404` for a plaintext vault (no `.vault.json` yet).
   */
  getVault(): Promise<VaultResult>
  /**
   * `POST /api/vault/unlock` — asks the server to unlock a **server-managed**
   * vault and return its key. Fails with `403` for an end-to-end vault (the
   * server can't), `503` if the server has no server key.
   */
  unlockVault(): Promise<VaultUnlockResult>
  /**
   * Verifies the configured credentials with a lightweight authenticated
   * request, and reports the server's version when it exposes one.
   */
  whoami(): Promise<WhoamiResult>
  /**
   * `DELETE /api/keys?id=` — revokes an API key of this account, by default
   * the one this client signs with. Takes effect on the server's next request;
   * for an encrypted vault it also removes the key's Vault Key wrap.
   */
  revokeKey(keyId?: string): Promise<OkResult>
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
          ...(config.remoteMcp ? { 'X-Tinker-Remote-Mcp': '1' } : {}),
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
      throw new TinkerApiError(describeApiError(raw.data, raw.status), raw.status, raw.data)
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
      // A 409 normally means "already exists" -> retry as an update. The vault
      // guardrails also answer 409, and retrying those as a PUT would just hit
      // the same wall with a worse message, so report them directly.
      if (raw.status === 409 && VAULT_REFUSALS.has(raw.data?.error ?? '')) {
        throw new TinkerApiError(describeApiError(raw.data, raw.status), raw.status, raw.data)
      }
      if (raw.status === 409) {
        const body = await request<UpdateFileResult>('/api/files', {
          method: 'PUT',
          body: { path: p, content },
        })
        return { created: false, body }
      }
      if (!raw.ok) {
        throw new TinkerApiError(describeApiError(raw.data, raw.status), raw.status, raw.data)
      }
      return { created: true, body: raw.data as CreateFileResult }
    },

    writeWithMtime: (p, content, mtime) =>
      request<UpdateFileResult>('/api/files', { method: 'PUT', body: { path: p, content, mtime } }),

    remove: (p) => request<OkResult>('/api/files', { method: 'DELETE', query: { path: p } }),

    move: (oldPath, newPath) =>
      request<OkResult>('/api/files/rename', { method: 'POST', body: { oldPath, newPath } }),

    setFolderOrder: (folderPath, order) =>
      request<OkResult>('/api/order', { method: 'PUT', body: { folderPath, order } }),

    setPinned: (p, pinned) => request<PinResponse>('/api/order/pin', { method: 'PUT', body: { path: p, pinned } }),

    publish: (p, title, content) =>
      request<OkResult>('/api/blog/publish', { method: 'POST', body: { path: p, ...(title ? { title } : {}), content } }),

    unpublish: (p) => request<OkResult>('/api/blog/unpublish', { method: 'POST', body: { path: p } }),

    publishedPaths: () => request<PublishedPathsResult>('/api/blog/status'),

    blogConfig: () => request<BlogConfigResult>('/api/blog/config'),

    share: (p, title, content) =>
      request<{ token: string }>('/api/share', { method: 'POST', body: { path: p, title, content } }),

    unshare: (p) => request<OkResult>('/api/share', { method: 'DELETE', query: { path: p } }),

    shareToken: (p) => request<ShareTokenResult>('/api/share', { query: { path: p } }),

    sharedPaths: () => request<SharedPathsResult>('/api/share/status'),

    recycleList: () => request<{ entries: RecycleEntryResult[] }>('/api/recycle'),

    recycleRead: (id) => request<RecycleContentResult>('/api/recycle', { query: { id } }),

    recycleRestore: (id, conflict) =>
      request<{ ok: true; restoredPath: string }>('/api/recycle/restore', { method: 'POST', body: { id, conflict } }),

    recyclePurge: (id) => request<OkResult>('/api/recycle', { method: 'DELETE', query: { id } }),

    recycleEmpty: () => request<OkResult>('/api/recycle', { method: 'DELETE', query: { all: '1' } }),

    mkdir: (p) => request<OkResult>('/api/folders', { method: 'POST', body: { path: p } }),

    rmdir: (p) => request<OkResult>('/api/folders', { method: 'DELETE', query: { path: p } }),

    search: (q) => request<SearchResult>('/api/search', { query: { q } }),

    getVault: () => request<VaultResult>('/api/vault'),
    unlockVault: () => request<VaultUnlockResult>('/api/vault/unlock', { method: 'POST' }),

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

    revokeKey: (keyId = config.keyId) =>
      request<OkResult>('/api/keys', { method: 'DELETE', query: { id: keyId } }),
  }
}

// ---------------------------------------------------------------------------
// Sync — two-way sync between the vault and a local directory
// ---------------------------------------------------------------------------

/** A remote file's path (relative to the vault root) and mtime, flattened out of the tree. @private */
interface RemoteFile {
  path: string
  mtime: number
  /** Bytes. `undefined` from a server predating the field — treated as "unknown",
   *  which forces a content fetch rather than a guess. */
  size?: number
}

/**
 * Recursively flattens a {@link TreeNode} tree into a flat list of files
 * (folders are descended into but not emitted themselves).
 * @private
 */
function flattenRemoteFiles(nodes: TreeNode[], out: RemoteFile[] = []): RemoteFile[] {
  for (const node of nodes) {
    if (node.type === 'file') out.push({ path: node.path, mtime: node.mtime ?? 0, size: node.size })
    if (node.children?.length) flattenRemoteFiles(node.children, out)
  }
  return out
}

/** A local note file (`.md`, `.html`) discovered during a sync walk. @private */
interface LocalFile {
  relPath: string
  absPath: string
  mtime: number
  size: number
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
    } else if (entry.isFile() && isNotePath(entry.name)) {
      const stat = fs.statSync(abs)
      out.push({
        relPath: rel,
        absPath: abs,
        mtime: Math.floor(stat.mtimeMs / 1000),
        size: stat.size,
      })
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
async function uploadFile(
  client: TinkerClient,
  remotePath: string,
  absPath: string,
  mtime: number,
  codec?: SyncCodec
) {
  const plaintext = fs.readFileSync(absPath, 'utf-8')
  const content = codec ? await codec.encrypt(plaintext, remotePath) : plaintext
  await client.writeWithMtime(remotePath, content, mtime)

  // The server prepends YAML frontmatter to any note that doesn't already have
  // it, so what it stored is not what we sent. Left alone, the two copies can
  // never be byte-equal, and the next local edit is reported as a conflict
  // whose only real difference is frontmatter the server itself added — a
  // false positive manufactured by the sync. Read back and adopt the stored
  // version so both sides agree. Gated on the one condition that triggers the
  // rewrite, so an ordinary upload costs no extra request.
  if (content.startsWith('---')) return
  try {
    const stored = await client.read(remotePath)
    if (typeof stored?.content !== 'string' || stored.content === content) return
    fs.writeFileSync(absPath, stored.content)
    const date = new Date(mtime * 1000)
    fs.utimesSync(absPath, date, date)
  } catch {
    // Best effort: the upload itself succeeded, which is what mattered. Worst
    // case the pair converges on a later run.
  }
}

/**
 * Downloads `remotePath` to `absPath` and sets its local mtime to match the
 * remote value. Writes to a sibling temp file and renames over the target so
 * a crash or Ctrl-C mid-write can never leave a truncated/empty note on disk.
 * @private
 */
async function downloadFile(
  client: TinkerClient,
  remotePath: string,
  absPath: string,
  mtime: number,
  codec?: SyncCodec
) {
  const data = await client.read(remotePath)
  if (typeof data?.content !== 'string') {
    // Never overwrite a local note with nothing because the response was an
    // unexpected shape.
    throw new Error(`server returned no content for ${remotePath}`)
  }
  const content = codec ? await codec.decrypt(data.content, remotePath) : data.content
  fs.mkdirSync(path.dirname(absPath), { recursive: true })
  const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(tmpPath, content)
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

/**
 * Contents of `<localDir>/.sync-track` — the local dir's memory of its last
 * sync. Never sent to the server.
 * @private
 */
interface SyncTrack {
  remoteDir: string // '' = whole vault
  /**
   * Unix seconds of the last successful sync, or `undefined` if it has never
   * completed one (or the file predates this field).
   *
   * This is what separates "one side changed" from "both sides changed".
   * Without it, a note you edited locally and a note edited in two places look
   * identical — both merely differ from the other side — so every ordinary
   * edit would have to be confirmed. A sync stamps both copies to the same
   * mtime, so anything whose mtime is past this moment has been touched since.
   */
  lastSyncAt?: number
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
  const obj = parsed as { remoteDir?: unknown; lastSyncAt?: unknown } | null
  const remoteDir = obj?.remoteDir
  if (typeof remoteDir !== 'string') {
    return { status: 'corrupt', reason: 'missing or non-string "remoteDir"' }
  }
  // A missing or nonsense lastSyncAt is not corruption — it just means "no
  // baseline", which every side of the plan already handles conservatively.
  const lastSyncAt =
    typeof obj?.lastSyncAt === 'number' && Number.isFinite(obj.lastSyncAt) && obj.lastSyncAt > 0
      ? obj.lastSyncAt
      : undefined
  return { status: 'ok', track: { remoteDir, lastSyncAt } }
}

/** Persists the resolved remote scope to `<localDir>/.sync-track`. @private */
function writeSyncTrack(localDir: string, track: SyncTrack): void {
  fs.writeFileSync(syncTrackPath(localDir), JSON.stringify(track, null, 2) + '\n')
}

/**
 * Records that a sync just finished, establishing the baseline the next run
 * uses to tell a one-sided edit from a genuine divergence.
 *
 * Called even when files failed or conflicts were left unresolved: those show
 * up next time as mtimes that differ while neither side is past the baseline,
 * which the planner settles on content rather than on the timestamp.
 * @public
 * @param localDir - The synced directory.
 * @param remoteDir - The vault scope it is bound to (`''` = whole vault).
 */
export function markSynced(localDir: string, remoteDir: string): void {
  writeSyncTrack(localDir, { remoteDir, lastSyncAt: Math.floor(Date.now() / 1000) })
}

/**
 * What a {@link SyncAction} does.
 *
 * `touch` transfers nothing: the two copies were found byte-identical despite
 * differing mtimes, so only the local timestamp is corrected. Without it a
 * `cp -r`'d directory would be re-examined in full on every single run.
 * @public
 */
export type SyncKind = 'download' | 'upload' | 'touch'

/** A single planned file transfer produced by {@link planSync}. @public */
export interface SyncAction {
  path: string // relative to localDir / relative to remoteDir scope
  remotePath: string // full path on the server (includes remoteDir prefix)
  absPath: string // local absolute path
  kind: SyncKind
  reason: 'new' | 'updated' | 'identical'
  localMtime?: number
  remoteMtime?: number
  localSize?: number
  remoteSize?: number
}

/**
 * A file that exists on both sides with different mtimes *and* different
 * content.
 *
 * mtime alone cannot say which side is authoritative — it moves for reasons
 * that have nothing to do with editing (`cp -r`, `git checkout`, a backup
 * restore, a no-op save), and it is compared across two machines whose clocks
 * need not agree. So a genuine content divergence is never resolved by
 * guessing: it is reported and left for a human (or an agent that has read
 * both versions) to decide.
 * @public
 */
export interface SyncConflict {
  path: string
  remotePath: string
  absPath: string
  localMtime: number
  remoteMtime: number
  localSize: number
  remoteSize: number
}

/** How an unattended run should settle conflicts. `undefined` = leave them alone. @public */
export type ConflictPreference = 'local' | 'server' | undefined

/**
 * Encrypt/decrypt hook for {@link planSync}/{@link applySync}, so this module
 * stays free of any dependency on `crypto.ts` or vault state — the caller
 * (`tinker-note-cli.ts`, which already owns the device credential and vault
 * lookup) supplies it. Every point where note content crosses the sync
 * boundary — the diff comparison, and the actual upload/download transfer —
 * goes through it, so a plaintext comparison is never made against fetched
 * ciphertext. `undefined` (no codec) leaves content untouched, matching a
 * plaintext vault or an older caller that hasn't been updated.
 * @public
 */
export interface SyncCodec {
  /** Decrypts server content read from `remotePath`; a no-op for a plaintext vault's caller. */
  decrypt(content: string, remotePath: string): Promise<string>
  /** Encrypts local plaintext before it is sent to `remotePath`. */
  encrypt(plaintext: string, remotePath: string): Promise<string>
}

/** Full result of {@link planSync}: every action plus summary counts. @public */
export interface SyncPlan {
  localDir: string
  remoteDir: string // '' = whole vault
  actions: SyncAction[]
  /** Divergent files. Never included in `actions` — they carry no decision yet. */
  conflicts: SyncConflict[]
  /** The baseline this plan was computed against; `undefined` on a first sync. */
  lastSyncAt?: number
  unchanged: number
  uploadCount: number
  downloadCount: number
  touchCount: number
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
 * @param opts - `localDir` to sync from/to, an optional `remoteDir` scope, and
 *   an optional {@link SyncCodec} to decrypt fetched remote content before it
 *   is compared against (plaintext) local content — required for a correct
 *   diff against an encrypted vault; omit for a plaintext vault.
 * @returns The {@link SyncPlan} describing what would change.
 * @example
 * ```ts
 * const plan = await planSync(client, { localDir: './notes' })
 * console.log(plan.uploadCount, plan.downloadCount)
 * ```
 */
export async function planSync(
  client: TinkerClient,
  opts: { localDir: string; remoteDir?: string; codec?: SyncCodec }
): Promise<SyncPlan> {
  const localDir = opts.localDir
  const codec = opts.codec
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
  // Re-scoping invalidates the baseline: the files being compared are not the
  // ones the previous sync left behind.
  const scopeChanged =
    tracked.status !== 'ok' || (explicitRemoteDir !== undefined && explicitRemoteDir !== tracked.track.remoteDir)
  const lastSyncAt = scopeChanged ? undefined : tracked.track.lastSyncAt
  if (explicitRemoteDir !== undefined || tracked.status !== 'ok') {
    writeSyncTrack(localDir, { remoteDir, lastSyncAt })
  }

  remoteReadCache.clear()
  const treeData = await client.listTree()
  const remotePrefix = remoteDir ? `${remoteDir}/` : ''
  const remoteMap = new Map<string, RemoteFile>(
    flattenRemoteFiles(treeData.tree ?? [])
      .filter((f) => !remoteDir || f.path.startsWith(remotePrefix))
      .map((f) => [remoteDir ? f.path.slice(remotePrefix.length) : f.path, f])
  )

  const localMap = new Map(walkLocalMd(localDir, '').map((f) => [f.relPath, f]))

  const allPaths = Array.from(new Set([...remoteMap.keys(), ...localMap.keys()])).sort()

  const actions: SyncAction[] = []
  const conflicts: SyncConflict[] = []
  let unchanged = 0

  for (const p of allPaths) {
    const remote = remoteMap.get(p)
    const local = localMap.get(p)
    const absPath = local?.absPath ?? path.join(localDir, ...p.split('/'))
    const remotePath = remoteDir ? `${remoteDir}/${p}` : p

    if (!remote) {
      actions.push({
        path: p, remotePath, absPath,
        kind: 'upload', reason: 'new',
        localMtime: local!.mtime, localSize: local!.size,
      })
      continue
    }
    if (!local) {
      actions.push({
        path: p, remotePath, absPath,
        kind: 'download', reason: 'new',
        remoteMtime: remote.mtime, remoteSize: remote.size,
      })
      continue
    }
    if (remote.mtime === local.mtime) {
      // Equal mtimes usually mean a previous sync stamped both sides. But
      // mtime has one-second granularity, so two edits landing in the same
      // second also look equal — and treating that as "unchanged" hides a
      // real divergence completely, which is the one outcome this command
      // must never produce. Different sizes settle it for free; matching
      // sizes are only worth a fetch when both sides moved since the
      // baseline, which is rare.
      //
      // None of this size reasoning holds under a codec: `remote.size` is
      // ciphertext (envelope) length, which never equals the plaintext size
      // even for byte-identical content, and a mismatch there proves nothing
      // either way. With a codec, size is skipped entirely and the answer
      // comes only from `contentDiffers`, which decrypts before comparing.
      const sameSize = !codec && (remote.size === undefined || remote.size === local.size)
      const bothMovedSinceSync =
        lastSyncAt !== undefined && local.mtime > lastSyncAt && remote.mtime > lastSyncAt
      if (sameSize && !bothMovedSinceSync) {
        unchanged++
        continue
      }
      const differs = codec
        ? await contentDiffers(client, remotePath, local, remote, codec)
        : !sameSize || (await contentDiffers(client, remotePath, local, remote, codec))
      if (differs) {
        conflicts.push({
          path: p, remotePath, absPath,
          localMtime: local.mtime, remoteMtime: remote.mtime,
          localSize: local.size,
          remoteSize: await remoteContentSize(client, remotePath, remote, codec),
        })
      } else {
        unchanged++
      }
      continue
    }

    // The timestamps disagree, so at least one side moved. Which one is the
    // whole question: a sync stamps both copies to the same mtime, so anything
    // later than the last sync has been touched since it.
    const localTouched = lastSyncAt === undefined || local.mtime > lastSyncAt
    const remoteTouched = lastSyncAt === undefined || remote.mtime > lastSyncAt

    if (localTouched && !remoteTouched) {
      actions.push({
        path: p, remotePath, absPath,
        kind: 'upload', reason: 'updated',
        localMtime: local.mtime, remoteMtime: remote.mtime,
        localSize: local.size, remoteSize: remote.size,
      })
      continue
    }
    if (remoteTouched && !localTouched) {
      actions.push({
        path: p, remotePath, absPath,
        kind: 'download', reason: 'updated',
        localMtime: local.mtime, remoteMtime: remote.mtime,
        localSize: local.size, remoteSize: remote.size,
      })
      continue
    }
    // Neither side is newer than the baseline yet their mtimes differ — the
    // baseline is stale or a clock disagrees. Fall through and settle it on
    // content rather than picking a winner.

    // Both sides moved (or there is no baseline to say otherwise). Still not
    // proof of divergence: mtime moves without content moving. Settle it on
    // the bytes, which are the only thing that actually matters.
    const remoteSize = await remoteContentSize(client, remotePath, remote, codec)
    const differs = await contentDiffers(client, remotePath, local, remote, codec)
    if (differs) {
      conflicts.push({
        path: p, remotePath, absPath,
        localMtime: local.mtime, remoteMtime: remote.mtime,
        localSize: local.size, remoteSize,
      })
    } else {
      // Identical bytes, stale timestamp. Correcting the local mtime is a
      // metadata-only fix — no content is written on either side.
      actions.push({
        path: p, remotePath, absPath,
        kind: 'touch', reason: 'identical',
        localMtime: local.mtime, remoteMtime: remote.mtime,
        localSize: local.size, remoteSize,
      })
    }
  }

  return {
    localDir,
    remoteDir,
    actions,
    conflicts,
    lastSyncAt,
    unchanged,
    uploadCount: actions.filter((a) => a.kind === 'upload').length,
    downloadCount: actions.filter((a) => a.kind === 'download').length,
    touchCount: actions.filter((a) => a.kind === 'touch').length,
  }
}

/**
 * Remote byte size, fetching the file only if the server didn't report one
 * (an older server predating the `size` field on tree nodes).
 * @private
 */
async function remoteContentSize(
  client: TinkerClient,
  remotePath: string,
  remote: RemoteFile,
  codec?: SyncCodec
): Promise<number> {
  if (typeof remote.size === 'number') return remote.size
  const cached = await readRemoteCached(client, remotePath, codec)
  return cached === null ? 0 : Buffer.byteLength(cached, 'utf-8')
}

/**
 * True when the two copies of a file hold different bytes.
 *
 * Size is a free pre-filter: different sizes cannot be identical content, so
 * the common case is answered without a fetch. Only when the sizes match does
 * this pay for the remote content, which is what keeps a `cp -r` (every mtime
 * bumped, no byte changed) from being reported as a vault-wide conflict.
 * @private
 */
async function contentDiffers(
  client: TinkerClient,
  remotePath: string,
  local: LocalFile,
  remote: RemoteFile,
  codec?: SyncCodec
): Promise<boolean> {
  // For an encrypted vault, `remote.size` is ciphertext (envelope) length,
  // while `local.size` is the plaintext file on disk — these are never
  // comparable, even for byte-identical content (the envelope header and
  // base64 encoding alone make ciphertext larger). Applying this pre-filter
  // anyway would return "differs" on every encrypted note unconditionally,
  // without ever decrypting to check — a real correctness bug, not just a
  // slower path. So the pre-filter only fires without a codec. A
  // `plen`-aware pre-filter (the envelope header already carries the true
  // plaintext length — see `cli/crypto.ts`) would restore a fast path for
  // an encrypted vault too but wasn't built in this pass; `remote.size`
  // would need `plen` substituted in wherever the file tree/manifest
  // responses populate it.
  if (!codec && typeof remote.size === 'number' && remote.size !== local.size) return true
  const remoteContent = await readRemoteCached(client, remotePath, codec)
  // Unreadable remote: treat as divergent rather than silently touching over it.
  if (remoteContent === null) return true
  let localContent: string
  try {
    localContent = fs.readFileSync(local.absPath, 'utf-8')
  } catch {
    return true
  }
  return localContent !== remoteContent
}

/**
 * Per-plan memo for remote reads, so a file whose size the server omitted
 * isn't fetched twice (once to size it, once to compare it).
 * @private
 */
const remoteReadCache = new Map<string, string | null>()

async function readRemoteCached(
  client: TinkerClient,
  remotePath: string,
  codec?: SyncCodec
): Promise<string | null> {
  if (remoteReadCache.has(remotePath)) return remoteReadCache.get(remotePath)!
  let result: string | null
  try {
    const data = await client.read(remotePath)
    const raw = typeof data?.content === 'string' ? data.content : null
    result = raw !== null && codec ? await codec.decrypt(raw, remotePath) : raw
  } catch {
    result = null
  }
  remoteReadCache.set(remotePath, result)
  return result
}

/** One action that could not be applied, with the reason. @public */
export interface SyncFailure {
  path: string
  kind: SyncKind
  error: string
}

/** Outcome of {@link applySync}: what actually transferred, and what didn't. @public */
export interface SyncOutcome {
  downloaded: number
  uploaded: number
  touched: number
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
  actions: SyncAction[],
  codec?: SyncCodec
): Promise<SyncOutcome> {
  let downloaded = 0
  let uploaded = 0
  let touched = 0
  const failed: SyncFailure[] = []

  for (const a of actions) {
    try {
      if (a.kind === 'download') {
        await downloadFile(client, a.remotePath, a.absPath, a.remoteMtime!, codec)
        downloaded++
      } else if (a.kind === 'upload') {
        await uploadFile(client, a.remotePath, a.absPath, a.localMtime!, codec)
        uploaded++
      } else {
        // Content already matches — only the local timestamp is corrected.
        const date = new Date(a.remoteMtime! * 1000)
        fs.utimesSync(a.absPath, date, date)
        touched++
      }
    } catch (err) {
      failed.push({
        path: a.path,
        kind: a.kind,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return { downloaded, uploaded, touched, failed }
}

/**
 * Turns resolved {@link SyncConflict}s into ordinary {@link SyncAction}s.
 *
 * Kept separate from {@link planSync} on purpose: a conflict only becomes an
 * action once something has actually decided it — a person at the prompt, or
 * an explicit `--prefer`. Nothing here infers a winner.
 * @public
 * @param conflicts - The conflicts to resolve.
 * @param choose - Returns the winning side per conflict, or `'skip'` to leave it.
 */
export function resolveConflicts(
  conflicts: SyncConflict[],
  choose: (c: SyncConflict) => 'local' | 'server' | 'skip'
): SyncAction[] {
  const actions: SyncAction[] = []
  for (const c of conflicts) {
    const pick = choose(c)
    if (pick === 'skip') continue
    actions.push({
      path: c.path,
      remotePath: c.remotePath,
      absPath: c.absPath,
      kind: pick === 'local' ? 'upload' : 'download',
      reason: 'new',
      localMtime: c.localMtime,
      remoteMtime: c.remoteMtime,
      localSize: c.localSize,
      remoteSize: c.remoteSize,
    })
  }
  return actions
}
