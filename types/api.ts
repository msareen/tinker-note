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
