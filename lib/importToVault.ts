/**
 * Copies notes into a vault: one file, a folder tree, or a drop from the OS.
 *
 * Shared by the web drag-drop and the desktop app. It never touches a
 * filesystem or the network itself: the source is a list of readers, and the
 * vault is whatever `NotesBackend` it is given, so it runs under `bun test`
 * against `MemoryBackend`.
 *
 * - Folder structure is preserved; only notes (`.md`, `.html`) are imported,
 *   everything else is reported as skipped.
 * - A relative image in a Markdown note (`![](img/a.png)`) is uploaded through
 *   the media pipeline and rewritten to `media://<file>`; a missing one is left
 *   as it was and reported.
 * - An existing destination is resolved by a policy (replace / keep both / skip,
 *   optionally asked per file). A destination that already holds *this* note
 *   (same text, image links aside) is recognised, so re-running an interrupted
 *   import finishes it without duplicates.
 * - For an encrypted vault the caller passes `encrypt`/`decrypt`; the backend
 *   only ever carries what `encrypt` returned.
 * - `move` removes the source only after the written note was read back and
 *   matches.
 */
import { isMarkdownPath, isNotePath, noteExtension, stripNoteExtension } from '@/lib/fileTypes'
import type { NotesBackend } from '@/lib/backend/types'
import type { FileTreeNode as TreeNode } from '@/types'

export type CollisionPolicy = 'replace' | 'keep-both' | 'skip'

export interface ImportSource {
  /** Path under the dropped root, `/`-separated (`notes/a.md`; a lone file is just `a.md`). */
  relPath: string
  /** Reads the note as text. */
  read(): Promise<string>
}

export interface ImageFile {
  name: string
  type: string
  bytes: Uint8Array
}

export interface ImportEnv {
  backend: Pick<NotesBackend, 'tree' | 'create' | 'update' | 'mkdir' | 'read'>
  /** Reads a file next to the sources, by a path relative to the dropped root; null when it does not exist. */
  readAsset?(relPath: string): Promise<ImageFile | null>
  /** Stores an image/audio/video and returns the file name `media://` should point at. */
  uploadMedia?(file: ImageFile): Promise<string>
  encrypt?(content: string, path: string): Promise<string>
  decrypt?(content: string, path: string): Promise<string>
  /** Called after a verified copy in `move` mode. */
  removeSource?(source: ImportSource): Promise<void>
}

export interface ImportOptions {
  /** Vault folder the dropped items land in (`''` = vault root). */
  destFolder: string
  mode?: 'copy' | 'move'
  /** A fixed answer, or a function asked once per colliding file (it may remember an "apply to all"). */
  onCollision?: CollisionPolicy | ((path: string) => Promise<CollisionPolicy>)
  /** Notes larger than this are refused instead of uploaded. Default 10 MiB. */
  maxNoteBytes?: number
  concurrency?: number
  signal?: AbortSignal
  onProgress?: (p: ImportProgress) => void
}

export interface ImportProgress {
  done: number
  total: number
  current: string
}

export interface ImportResult {
  imported: { from: string; to: string }[]
  /** Already in the vault with the same content (a resumed import). */
  alreadyThere: string[]
  replaced: string[]
  /** Skipped by policy. */
  skipped: string[]
  /** Not a note (`.png`, `.pdf` …): never imported on their own. */
  notNotes: string[]
  failed: { path: string; error: string }[]
  /** Relative images that could not be found; their links are left untouched. */
  missingImages: { note: string; target: string }[]
  mediaUploaded: number
  /** In `move` mode: sources removed after a verified copy. */
  movedSources: string[]
  cancelled: boolean
}

const DEFAULT_MAX = 10 * 1024 * 1024
const IMAGE_RE = /(!\[[^\]\n]*\]\()(<[^>\n]+>|[^)\s]+)((?:\s+"[^"\n]*")?\))/g
const MEDIA_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
}

const isRemote = (t: string) => /^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(t) // http:, data:, media://, protocol-relative, anchors, absolute

function dirname(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

/** Resolves `target` against the note's folder; null when it climbs out of the dropped root. */
export function resolveRelative(noteRel: string, target: string): string | null {
  let decoded = target
  try {
    decoded = decodeURIComponent(target)
  } catch {
    /* keep as written */
  }
  const parts = dirname(noteRel) ? dirname(noteRel).split('/') : []
  for (const seg of decoded.split('?')[0].split('#')[0].split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(seg)
  }
  return parts.length ? parts.join('/') : null
}

/** The note with fenced code blocks masked, so image-looking text inside them is never rewritten. */
function mapOutsideFences(text: string, fn: (chunk: string) => string): string {
  const lines = text.split('\n')
  const out: string[] = []
  let chunk: string[] = []
  let fence: string | null = null
  const flush = () => {
    if (chunk.length) out.push(fn(chunk.join('\n')))
    chunk = []
  }
  for (const line of lines) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fence === null && m) {
      flush()
      fence = m[1][0]
      out.push(line)
    } else if (fence !== null) {
      out.push(line)
      if (m && m[1][0] === fence) fence = null
    } else chunk.push(line)
  }
  flush()
  return out.join('\n')
}

/** Same text with every image target blanked: what "this note, ignoring where its images live" means. */
export function normaliseForCompare(text: string): string {
  return mapOutsideFences(text, (c) => c.replace(IMAGE_RE, '$1IMG$3')).replace(/\r\n/g, '\n').replace(/\s+$/, '')
}

interface Rewrite {
  text: string
  uploaded: number
  missing: string[]
}

async function rewriteImages(noteRel: string, text: string, env: ImportEnv, cache: Map<string, Promise<string | null>>): Promise<Rewrite> {
  if (!env.readAsset || !env.uploadMedia) return { text, uploaded: 0, missing: [] }
  const found: { match: string; pre: string; target: string; post: string; abs: string }[] = []
  mapOutsideFences(text, (chunk) => {
    for (const m of chunk.matchAll(IMAGE_RE)) {
      const target = m[2].startsWith('<') ? m[2].slice(1, -1) : m[2]
      if (isRemote(target)) continue
      const abs = resolveRelative(noteRel, target)
      found.push({ match: m[0], pre: m[1], target, post: m[3], abs: abs ?? '' })
    }
    return chunk
  })
  const missing: string[] = []
  let uploaded = 0
  const replacements = new Map<string, string>()
  for (const f of found) {
    if (!f.abs) { missing.push(f.target); continue }
    let pending = cache.get(f.abs)
    const fresh = !pending
    if (!pending) {
      pending = (async () => {
        const file = await env.readAsset!(f.abs)
        if (!file) return null
        const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
        return env.uploadMedia!({ ...file, type: file.type || MEDIA_EXT[ext] || 'application/octet-stream' })
      })()
      cache.set(f.abs, pending)
    }
    const filename = await pending
    if (!filename) { missing.push(f.target); continue }
    if (fresh) uploaded++
    replacements.set(f.match, `${f.pre}media://${filename}${f.post}`)
  }
  const out = mapOutsideFences(text, (chunk) => chunk.replace(IMAGE_RE, (m) => replacements.get(m) ?? m))
  return { text: out, uploaded, missing }
}

function flattenFiles(nodes: TreeNode[], into: Set<string>, folders: Set<string>) {
  for (const n of nodes) {
    if (n.type === 'folder') {
      folders.add(n.path)
      if (n.children) flattenFiles(n.children, into, folders)
    } else into.add(n.path)
  }
}

const join = (a: string, b: string) => (a ? `${a}/${b}` : b)

export async function importToVault(sources: ImportSource[], env: ImportEnv, opts: ImportOptions): Promise<ImportResult> {
  const result: ImportResult = { imported: [], alreadyThere: [], replaced: [], skipped: [], notNotes: [], failed: [], missingImages: [], mediaUploaded: 0, movedSources: [], cancelled: false }
  const max = opts.maxNoteBytes ?? DEFAULT_MAX
  const notes = sources.filter((s) => isNotePath(s.relPath))
  result.notNotes = sources.filter((s) => !isNotePath(s.relPath)).map((s) => s.relPath)

  const tree = await env.backend.tree({ invalidate: true })
  const files = new Set<string>()
  const folders = new Set<string>()
  if (tree.ok) flattenFiles(tree.data.tree, files, folders)
  const lower = new Set([...files].map((p) => p.toLowerCase()))

  // Folders first, shallowest first, so a note never races its own folder.
  const wanted = new Set<string>()
  for (const s of notes) {
    const parts = dirname(join(opts.destFolder, s.relPath)).split('/').filter(Boolean)
    for (let i = 1; i <= parts.length; i++) wanted.add(parts.slice(0, i).join('/'))
  }
  for (const dir of [...wanted].sort((a, b) => a.split('/').length - b.split('/').length)) {
    if (folders.has(dir)) continue
    const r = await env.backend.mkdir(dir)
    if (r.ok || r.code === 'exists') folders.add(dir)
    else result.failed.push({ path: dir, error: `Could not create folder (${r.code ?? r.status})` })
  }

  const assetCache = new Map<string, Promise<string | null>>()
  let done = 0
  let askQueue: Promise<unknown> = Promise.resolve()
  const decide = async (path: string): Promise<CollisionPolicy> => {
    const p = opts.onCollision ?? 'keep-both'
    if (typeof p === 'string') return p
    // One question at a time, however many workers hit a collision.
    const answer = askQueue.then(() => p(path))
    askQueue = answer.catch(() => {})
    return answer
  }
  const uniqueName = (path: string): string => {
    const ext = noteExtension(path)
    const base = stripNoteExtension(path)
    for (let n = 2; ; n++) {
      const candidate = `${base}-${n}${ext}`
      if (!lower.has(candidate.toLowerCase())) return candidate
    }
  }

  async function importOne(src: ImportSource) {
    opts.onProgress?.({ done, total: notes.length, current: src.relPath })
    let target = join(opts.destFolder, src.relPath)
    try {
      const raw = await src.read()
      if (new TextEncoder().encode(raw).length > max) throw new Error('Too large to import')
      let text = raw
      if (isMarkdownPath(src.relPath)) {
        const rw = await rewriteImages(src.relPath, raw, env, assetCache)
        text = rw.text
        result.mediaUploaded += rw.uploaded
        for (const t of rw.missing) result.missingImages.push({ note: src.relPath, target: t })
      }

      let replacing = false
      if (lower.has(target.toLowerCase())) {
        const existing = await env.backend.read(target, { noStore: true })
        if (existing.ok) {
          const there = env.decrypt ? await env.decrypt(existing.data.content, target).catch(() => null) : existing.data.content
          if (there !== null && normaliseForCompare(there) === normaliseForCompare(raw)) {
            result.alreadyThere.push(target)
            return
          }
        }
        const policy = await decide(target)
        if (policy === 'skip') {
          result.skipped.push(target)
          return
        }
        if (policy === 'keep-both') {
          target = uniqueName(target)
        } else replacing = true
      }
      lower.add(target.toLowerCase())

      const body = env.encrypt ? await env.encrypt(text, target) : text
      const res = replacing ? await env.backend.update(target, body) : await env.backend.create(target, body)
      if (!res.ok) {
        // Lost a race to a note that appeared meanwhile: keep both rather than overwrite it.
        if (!replacing && res.code === 'exists') {
          const alt = uniqueName(target)
          lower.add(alt.toLowerCase())
          const again = await env.backend.create(alt, env.encrypt ? await env.encrypt(text, alt) : text)
          if (!again.ok) throw new Error(`Could not save (${again.code ?? again.status})`)
          target = alt
        } else throw new Error(`Could not save (${res.code ?? res.status})`)
      }
      if (replacing) result.replaced.push(target)
      result.imported.push({ from: src.relPath, to: target })

      if (opts.mode === 'move' && env.removeSource) {
        const back = await env.backend.read(target, { noStore: true })
        const readBack = back.ok ? (env.decrypt ? await env.decrypt(back.data.content, target).catch(() => null) : back.data.content) : null
        // Frontmatter may be added by the server for plaintext notes, so compare ignoring it.
        if (readBack !== null && stripFrontmatter(readBack).replace(/\s+$/, '') === stripFrontmatter(text).replace(/\s+$/, '')) {
          await env.removeSource(src)
          result.movedSources.push(src.relPath)
        } else result.failed.push({ path: src.relPath, error: 'Copied, but the read-back did not match, so the original was kept' })
      }
    } catch (e) {
      result.failed.push({ path: src.relPath, error: e instanceof Error ? e.message : String(e) })
    } finally {
      done++
      opts.onProgress?.({ done, total: notes.length, current: src.relPath })
    }
  }

  const queue = [...notes]
  const workers = Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 3, 8)) }, async () => {
    while (queue.length) {
      if (opts.signal?.aborted) {
        result.cancelled = true
        return
      }
      const next = queue.shift()!
      await importOne(next)
    }
  })
  await Promise.all(workers)
  if (opts.signal?.aborted) result.cancelled = true
  return result
}

function stripFrontmatter(s: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(s)
  return (m ? s.slice(m[0].length) : s).replace(/\r\n/g, '\n')
}
