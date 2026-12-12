import type { FileContent, FileTreeNode, SearchResult } from '@/types'

// Re-export FileContent so callers can import it from this module alongside
// the other API response types without needing a second import path.
export type { FileContent }

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/**
 * Returned by any endpoint when an error occurs (4xx or 5xx).
 */
export interface ErrorResponse {
  /** Human-readable description of what went wrong. */
  error: string
}

/**
 * Generic success acknowledgement.
 *
 * Used by: PUT /api/files, DELETE /api/files, POST /api/files/rename,
 * POST /api/folders, DELETE /api/folders.
 */
export interface OkResponse {
  /** Always `true`. Signals the operation completed without error. */
  ok: true
}

// ---------------------------------------------------------------------------
// GET /api/files
// ---------------------------------------------------------------------------

/**
 * Response for `GET /api/files` (no `?path` query param).
 *
 * Returns the authenticated user's full file tree, served from a
 * per-user in-process cache. Pass `?invalidate=1` to bust the cache
 * before building.
 */
export interface FileTreeResponse {
  /** Nested file/folder hierarchy rooted at the user's data directory. */
  tree: FileTreeNode[]
  /**
   * Unix timestamp (ms) when the cached tree was built.
   * Clients can use this to decide whether a refresh is needed.
   */
  cachedAt: number
  /**
   * Full paths (relative to the user's data dir) that the user has pinned.
   * Persisted in `.app-state.json` under `ordering.__pinned__`.
   */
  pinned: string[]
  /**
   * The full app-state ordering map: folder key → child names in order.
   * Returned so the client can shadow it locally and skip a full tree
   * refetch after a drag when local + server orderings already agree.
   */
  ordering: Record<string, string[]>
}

/** Response for `GET /api/order` — cheap order-only fetch for divergence checks. */
export interface OrderingResponse {
  ordering: Record<string, string[]>
}

// ---------------------------------------------------------------------------
// POST /api/files
// ---------------------------------------------------------------------------

/**
 * Request body for `POST /api/files` — create a new file.
 *
 * For `.md` files: if `content` does not begin with a YAML frontmatter
 * block (`---`), the server prepends `date` (ISO-8601 UTC) and
 * `source: web` before writing.
 */
export interface CreateFileRequest {
  /** Relative path (within the user's data directory) for the new file. */
  path: string
  /** Initial file content. Defaults to an empty string when omitted. */
  content?: string
  /**
   * When `true`, the new file is moved to the front of its folder's saved
   * order so it appears at the top of the sidebar instead of alphabetically.
   * Omitted by the CLI and by offline replays, which shouldn't reshuffle the
   * vault's order.
   */
  placeAtTop?: boolean
}

/**
 * Response for `POST /api/files` on success.
 *
 * Includes the final stored content, which may differ from the request
 * body when frontmatter was auto-injected.
 */
export interface CreateFileResponse {
  /** Always `true`. */
  ok: true
  /** Relative path of the newly created file. */
  path: string
  /** Final content written to disk, including any auto-prepended frontmatter. */
  content: string
}

// ---------------------------------------------------------------------------
// PUT /api/files
// ---------------------------------------------------------------------------

/**
 * Request body for `PUT /api/files` — overwrite an existing file (upsert).
 *
 * For `.md` files: if `content` does not begin with a YAML frontmatter
 * block (`---`), the server prepends `date` (ISO-8601 UTC) and
 * `source: web` before writing.
 */
export interface UpdateFileRequest {
  /** Relative path of the file to update. */
  path: string
  /** New file content. Defaults to an empty string when omitted. */
  content?: string
}

// ---------------------------------------------------------------------------
// POST /api/files/rename
// ---------------------------------------------------------------------------

/**
 * Request body for `POST /api/files/rename` — rename or move a file/folder.
 */
export interface RenameFileRequest {
  /** Current relative path of the file or folder. */
  oldPath: string
  /** Desired relative path after the rename or move. */
  newPath: string
}

// ---------------------------------------------------------------------------
// POST /api/files/copy
// ---------------------------------------------------------------------------

/** One file/folder to copy, identified by its relative path and type. */
export interface CopyItem {
  path: string
  type: 'file' | 'folder'
}

/**
 * Request body for `POST /api/files/copy` — duplicate one or more files/folders
 * into `destFolder`. Name collisions are resolved automatically (e.g. `Note copy.md`).
 */
export interface CopyFilesRequest {
  items: CopyItem[]
  /** Relative path of the destination folder. Use '' for the vault root. */
  destFolder: string
}

/** Per-item outcome of a copy operation. */
export interface CopyResult {
  oldPath: string
  newPath: string
}

/**
 * Response for `POST /api/files/copy`. Items that fail (e.g. copying a folder
 * into its own descendant) are reported in `failed` rather than aborting the batch.
 */
export interface CopyFilesResponse {
  ok: true
  copied: CopyResult[]
  failed?: { path: string; error: string }[]
}

// ---------------------------------------------------------------------------
// PUT /api/order
// ---------------------------------------------------------------------------

export interface FolderOrder {
  /** Relative path of the folder whose children are being ordered. Use '' for root. */
  folderPath: string
  /** Child names (not full paths) in the desired display order. */
  order: string[]
}

/**
 * Either one folder's order (the drag-and-drop case) or a batch of them in a
 * single request — used when a local sort view is committed to the vault, which
 * rewrites every folder at once and must not be a request per folder.
 */
export type UpdateOrderRequest = FolderOrder | { folders: FolderOrder[] }

// ---------------------------------------------------------------------------
// PUT /api/order/pin
// ---------------------------------------------------------------------------

export interface PinRequest {
  /** Full relative path of the file or folder to pin or unpin. */
  path: string
  /** True to add to pins, false to remove. */
  pinned: boolean
}

export interface PinResponse {
  ok: true
  /** Updated full list of pinned paths after the mutation. */
  pinned: string[]
}

// ---------------------------------------------------------------------------
// GET /api/folders
// ---------------------------------------------------------------------------

/**
 * Response for `GET /api/folders`.
 *
 * Returns the folder-only (no file leaves) directory tree. Used by the
 * drag-and-drop move picker to list valid drop targets.
 */
export interface FolderTreeResponse {
  /** Nested folder hierarchy; leaves are always folders, never files. */
  tree: FileTreeNode[]
}

// ---------------------------------------------------------------------------
// POST /api/folders
// ---------------------------------------------------------------------------

/**
 * Request body for `POST /api/folders` — create a new directory.
 */
export interface CreateFolderRequest {
  /** Relative path of the folder to create. */
  path: string
  /** See {@link CreateFileRequest.placeAtTop}. */
  placeAtTop?: boolean
}

// ---------------------------------------------------------------------------
// GET /api/search
// ---------------------------------------------------------------------------

/**
 * Response for `GET /api/search?q=<term>`.
 *
 * Returns an empty `results` array when `q` is blank or has no matches.
 */
export interface SearchResponse {
  /** Files that matched the query, each with per-line match detail. */
  results: SearchResult[]
}

// ---------------------------------------------------------------------------
// POST /api/render
// ---------------------------------------------------------------------------

/**
 * Request body for `POST /api/render` — convert markdown to HTML.
 */
export interface RenderRequest {
  /** Raw markdown string to render. */
  content: string
}

/**
 * Response for `POST /api/render` on success.
 */
export interface RenderResponse {
  /** Sanitized HTML produced from the submitted markdown. */
  html: string
}

// ---------------------------------------------------------------------------
// Blog types
// ---------------------------------------------------------------------------

export interface BlogEntry {
  page_path: string
  title: string
  published_date: string
}

export interface BlogListResponse {
  entries: BlogEntry[]
  total: number
  totalPages: number
}

export interface BlogPostResponse {
  html: string
  title: string
  publishedDate: string
}

export interface BlogStatusResponse {
  publishedPaths: string[]
}

// ---------------------------------------------------------------------------
// Media types
// ---------------------------------------------------------------------------

export interface MediaEntry {
  id: string
  name: string
  filename: string
  type: string
  size: number
  uploadedAt: string
  /**
   * Present only when this attachment was encrypted at upload time (an
   * encrypted vault) — see `lib/crypto/attachments.ts` and
   * `lib/crypto/keyring.ts#encryptAttachmentUpload`. Absent for a plaintext
   * vault's uploads, same opt-in-per-user philosophy as everything else in
   * the zero-knowledge design (see AGENTS.md's "End-to-end encryption" notes).
   */
  encryption?: {
    /** base64url AES-KW(VK_wrap, AK) — the attachment's own key, wrapped. */
    wrappedKey: string
    /** base64url 8-byte nonce prefix shared by every chunk. */
    noncePrefix: string
    /** Plaintext chunk size in bytes at encryption time — see `lib/crypto/attachments.ts`. */
    chunkSize: number
    plaintextSize: number
    /** Vault Key generation the wrap belongs to. */
    gen: number
  }
}

export interface MediaListResponse {
  entries: MediaEntry[]
}

export interface MediaUploadResponse {
  ok: true
  entry: MediaEntry
}

// ---------------------------------------------------------------------------
// POST /api/ai/transform
// ---------------------------------------------------------------------------

export interface AiTransformRequest {
  /** Markdown body to transform (no frontmatter). */
  content: string
  /** Preset key ('proofread' | 'format_and_proofread') or a custom prompt string. */
  prompt: 'proofread' | 'format_and_proofread' | string
}

export interface AiTransformResponse {
  /** AI-transformed markdown body. */
  result: string
}

// ---------------------------------------------------------------------------
// POST /api/ai/transcribe
// ---------------------------------------------------------------------------

/**
 * Response for `POST /api/ai/transcribe`.
 *
 * Request is `multipart/form-data` with an `audio` Blob field.
 */
export interface TranscribeResponse {
  /** Verbatim transcription of the submitted audio. */
  text: string
}

// ---------------------------------------------------------------------------
// POST /api/ai/transcribe-image
// ---------------------------------------------------------------------------

export interface TranscribeImageRequest {
  /** On-disk filename (MediaEntry.filename) of an already-uploaded image. */
  filename: string
}

export interface TranscribeImageResponse {
  /** Transcribed text or image description; null if nothing could be produced. */
  text: string | null
}

// ---------------------------------------------------------------------------
// GET/PUT /api/vault
// ---------------------------------------------------------------------------

/** Argon2id parameters used to derive the Key Encryption Key from the Vault Password. */
export interface VaultKdfParams {
  alg: 'argon2id'
  /** Memory cost in KiB (e.g. 65536 = 64 MiB). */
  m: number
  /** Time cost (iterations). */
  t: number
  /** Parallelism. */
  p: number
  /** base64url-encoded random salt, unique per user. */
  salt: string
}

/** An AES-KW–wrapped copy of the Vault Key, opaque to the server. */
export interface VaultKeyWrap {
  alg: 'AES-KW'
  /** base64url ciphertext. */
  ct: string
  createdAt?: string
}

/** An X25519-ECDH-derived wrap of the Vault Key to one device's public key. */
export interface VaultDeviceWrap {
  alg: 'X25519-HKDF-A256GCM'
  /** base64url device X25519 public key. */
  pub: string
  /** base64url ephemeral public key used for the ECDH. */
  epk: string
  /** base64url 12-byte AES-GCM nonce. */
  iv: string
  /** base64url ciphertext. */
  ct: string
  label: string
  /**
   * `'server'` only for `VaultFile.wraps.server` — the copy the server holds
   * in server-managed mode, wrapped to a key it derives per user from
   * `SERVER_VAULT_KEY` (`lib/serverVault.ts`).
   */
  kind: 'browser' | 'api-key' | 'server'
  /** Present only when `kind === 'api-key'` — the `.api-keys.json` record id. */
  keyId?: string
  createdAt: string
  lastSeenAt?: string
}

export interface VaultIdentity {
  /** base64url X25519 public key. */
  x25519Pub: string
  wrappedPriv: {
    /** base64url 12-byte AES-GCM nonce. */
    iv: string
    /** base64url ciphertext. */
    ct: string
  }
}

/**
 * The shape of `.vault.json` — everything the server is allowed to hold about
 * an encrypted vault. None of these fields let the server derive the Vault
 * Key; see AGENTS.md's zero-knowledge design notes.
 */
export interface VaultFile {
  version: 1
  /** Compare-and-swap counter. Every successful PUT increments this by one. */
  rev: number
  /** Current Vault Key generation. Bumped only by a full key rotation. */
  gen: number
  kdf: VaultKdfParams
  /**
   * Where the Key Encryption Key comes from. `'separate-password'` for Google
   * accounts and any password account that opted out of a shared secret;
   * `'login-password'` when the account password doubles as the vault
   * password (email/password accounts, by default).
   */
  kekSource: 'separate-password' | 'login-password'
  enrollment: {
    /**
     * `'running'` while the vault is mid-conversion — in either direction —
     * and the server accepts plaintext writes. `'done'` once every note is an
     * envelope, after which the server rejects plaintext note writes.
     */
    state: 'running' | 'done'
    /**
     * Which way a `'running'` conversion is going. Absent (or `'encrypting'`)
     * is the original meaning — an existing plaintext vault being encrypted.
     * `'decrypting'` marks "Disable encryption" in progress, so a resumed or
     * second device offers to *finish disabling* rather than re-encrypting
     * the notes that were already decrypted.
     */
    direction?: 'encrypting' | 'decrypting'
  }
  wraps: {
    password: VaultKeyWrap
    recovery?: VaultKeyWrap
    devices: Record<string, VaultDeviceWrap>
    /**
     * Present only in server-managed mode: the Vault Key wrapped to this
     * user's server key, `keyId` naming the `SERVER_VAULT_KEY_ID` it was made
     * under. Shaped exactly like a device wrap.
     */
    server?: VaultDeviceWrap
  }
  identity: VaultIdentity
  /**
   * Who can unlock the vault. Absent means `'zero-knowledge'` (only the
   * user's own devices and keys). `'server-managed'` means the user chose to
   * let the server unlock it too (`wraps.server`), for server unlock, server
   * search, admin password reset and the remote MCP endpoint.
   */
  access?: VaultAccess
  /**
   * Set when the vault is switched back from server-managed to zero-knowledge:
   * the `gen` the server last held a key for. The server has seen that key, so
   * zero-knowledge only really returns once a rotation takes `gen` above this
   * — until then Settings shows "Action needed". Cleared by that rotation.
   */
  serverAccessRevokedAtGen?: number
}

export type VaultAccess = 'zero-knowledge' | 'server-managed'

/** Response for `GET /api/vault/server-key` — this user's server public key. */
export interface ServerKeyResponse {
  kid: string
  /** base64url X25519 public key, derived for this user from the server's master seed. */
  pub: string
}

/** Response for `POST /api/vault/unlock` — the raw Vault Key, for a server-managed vault only. */
export interface ServerUnlockResponse {
  /** base64url 32-byte Vault Key. Import it and discard the string. */
  vk: string
  gen: number
}

/** Response for `GET /api/vault`. */
export type VaultResponse = VaultFile

/**
 * Request body for `PUT /api/vault`.
 *
 * `expectedRev` is the `rev` the client last read (`0` when creating a vault
 * for the first time). The server rejects the write with `409` and the
 * current record when `expectedRev` doesn't match what's on disk, so two
 * devices racing to add a wrap can never silently lose one.
 */
export interface UpdateVaultRequest {
  vault: Omit<VaultFile, 'rev'>
  expectedRev: number
  /**
   * `true` to create a vault (with `expectedRev: 0`). Without it, a write to a
   * missing vault is refused (`409 no-vault`), so a tab that still has a
   * deleted vault cached can't write it back.
   */
  create?: boolean
}

/** Response for a successful `PUT /api/vault`. */
export interface UpdateVaultResponse {
  ok: true
  rev: number
}

/** Response for a `409` from `PUT /api/vault` — a compare-and-swap conflict. */
export interface VaultConflictResponse {
  error: 'vault-conflict'
  current: VaultFile
}

/**
 * What a vault directory currently holds, by on-disk shape — counted by
 * header only (`isEnvelope`), never by reading content, so the server learns
 * nothing it couldn't already see. See `lib/vaultScan.ts`.
 */
/** `GET/PUT /api/app-state/plugins`: the user's marketplace choices for this vault. */
export interface PluginStatesResponse {
  states: Record<string, 'enabled' | 'disabled' | 'removed'>
}

/** One value a plugin stored (`.plugin-data/<plugin>/<key>.json`). The server never sees inside it. */
export interface PluginDataEntry {
  plugin: string
  key: string
  /** Seconds. */
  mtime: number
  /** Bytes on disk (an envelope's size for an encrypted vault). */
  size: number
}

export interface PluginDataListResponse {
  entries: PluginDataEntry[]
}

/** `GET /api/plugin-data?plugin=&key=`. `content` is JSON text, or an envelope in an encrypted vault. */
export interface PluginDataContentResponse {
  plugin: string
  key: string
  content: string
  mtime: number
}

/** `PUT /api/plugin-data`. `mtime` (seconds) is kept as the file's time, as `PUT /api/files` does. */
export interface PluginDataWriteRequest {
  plugin: string
  key: string
  content: string
  mtime?: number
}

export interface VaultScan {
  plaintextNotes: number
  envelopeNotes: number
  plaintextRecycle: number
  envelopeRecycle: number
  plaintextMedia: number
  encryptedMedia: number
  /** Values plugins stored (`.plugin-data/`): the fourth content class. */
  plaintextPluginData: number
  envelopePluginData: number
}

/**
 * `409` from `PUT /api/vault` when `enrollment.state` is moved to `'done'`
 * while plaintext notes remain, or from `DELETE /api/vault` while envelopes
 * remain. Carries the counts so the client can resume instead of guessing.
 */
export interface VaultIncompleteResponse {
  error: 'enrollment-incomplete' | 'vault-not-empty'
  scan: VaultScan
}

/**
 * `409` from `POST`/`PUT /api/files` once the account's vault is `'done'` and
 * the body isn't an envelope. Stops a stale tab, service worker, or outdated
 * CLI silently dropping plaintext into an encrypted vault.
 */
export interface VaultEncryptedResponse {
  error: 'vault-encrypted'
  message: string
}

/** Response for `GET /api/recycle?id=` — one recycled note's raw file content. */
export interface RecycleContentResponse {
  id: string
  fileName: string
  content: string
}

/** Request body for `PUT /api/recycle` — replaces one recycled note's content in place. */
export interface RecycleContentRequest {
  id: string
  content: string
}

// ---------------------------------------------------------------------------
// Email + password accounts (see AGENTS.md's "End-to-end encryption" notes)
// ---------------------------------------------------------------------------

/** Request body for `POST /api/auth/salt` — the first, unauthenticated step of a password login. */
export interface AuthSaltRequest {
  email: string
}

/**
 * Response for `POST /api/auth/salt`.
 *
 * Always the *vault's* KDF salt/params (there's exactly one Argon2id
 * derivation per user, shared by `KEK` and `authProof`) — never something
 * `.auth.json`-specific. For an email with no vault (unknown, Google-only,
 * not yet registered), this is a deterministic decoy rather than a 404, so
 * "no such account" is indistinguishable from "wrong password" and both
 * cost the same to answer.
 */
export type AuthSaltResponse = VaultKdfParams

/**
 * Request body for `POST /api/auth/register` — creates the `.users.json`
 * entry, the vault directory, `.vault.json`, and `.auth.json` in one call.
 */
export interface AuthRegisterRequest {
  email: string
  name?: string
  folderName: string
  /** `HKDF(MK, "tnk.v1.auth")`, base64url — never the password itself. */
  authProof: string
  vault: Omit<VaultFile, 'rev'>
}

/**
 * Request body for `PUT /api/auth/password` — a login-password account's
 * password change. Rewraps the Vault Key under a new KEK; no note is
 * re-encrypted. `authProofOld` proves the caller actually knows the current
 * password (a valid session alone isn't enough — see AGENTS.md's notes on
 * why this write touches two files and must roll back on partial failure).
 */
export interface AuthChangePasswordRequest {
  authProofOld: string
  authProofNew: string
  kdf: VaultKdfParams
  passwordWrap: VaultKeyWrap
  expectedRev: number
}

/** Request body for `POST /api/auth/recover/challenge` — step one of a recovery-key login reset (unauthenticated). */
export interface AuthRecoverChallengeRequest {
  email: string
}

/**
 * Response for `POST /api/auth/recover/challenge`. Always 200 with this shape —
 * an email with no eligible account gets a deterministic decoy, so probing
 * costs the same as a real one (see `lib/recoverChallenge.ts`).
 */
export interface AuthRecoverChallengeResponse {
  challengeId: string
  /** ms since epoch; the server recomputes its ephemeral key from this, so it is echoed back unchanged. */
  expiresAt: number
  /** base64url, 32 bytes — the server's ephemeral X25519 public key for this challenge. */
  ephPub: string
  vault: {
    rev: number
    gen: number
    /** `wraps.recovery.ct` — what the recovery key unwraps. */
    recoveryCt: string
    identity: VaultFile['identity']
  }
}

/**
 * Request body for `POST /api/auth/recover` — resets a login-password
 * account's login credential and password wrap, authorized by a proof that
 * the caller holds the Vault Key (see `lib/crypto/recoverProof.ts`).
 */
export interface AuthRecoverRequest {
  email: string
  challengeId: string
  expiresAt: number
  proof: string
  authProofNew: string
  kdf: VaultKdfParams
  passwordWrap: VaultKeyWrap
  expectedRev: number
}
