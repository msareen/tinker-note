import path from 'node:path'

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** A Windows reserved device name, with or without an extension (`CON`, `nul.md`, `COM1.txt`). */
export function isReservedName(segment: string): boolean {
  return RESERVED.test(segment.split('.')[0] ?? '')
}

/**
 * Splits a workspace-relative path from the renderer into safe segments, or
 * returns null. Rejects: absolute paths, drive letters, UNC, backslashes,
 * NUL/control characters, `..`, alternate data streams (`:`), reserved device
 * names, names with trailing dots/spaces, and empty segments. `''` is the root.
 */
export function splitRelPath(rel: string, platform: NodeJS.Platform = process.platform): string[] | null {
  if (typeof rel !== 'string' || rel.length > 4096) return null
  if (rel === '') return []
  // Rejected everywhere: control characters (NUL included) and backslashes (the renderer's separator is `/`).
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\\]/.test(rel)) return null
  if (rel.startsWith('/')) return null
  // Windows-only rules. On macOS and Linux `: * ? " < > |`, trailing dots/spaces and `con.md` are ordinary file names.
  const windows = platform === 'win32'
  if (windows && (/[:*?"<>|]/.test(rel) || /^[A-Za-z]:/.test(rel))) return null
  const segs = rel.split('/')
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..') return null
    if (windows && (/[. ]$/.test(s) || isReservedName(s))) return null
  }
  return segs
}

/**
 * True when `child` is `parent` or lies inside it. Case-insensitive on Windows and macOS, whose default
 * filesystems are (a case-sensitive APFS volume is treated the same, which can only ever be stricter about
 * nothing: both spellings of a folder would need to be granted-adjacent to matter); case-sensitive on Linux.
 */
export function isInside(parent: string, child: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = platform === 'win32' ? path.win32 : path.posix
  const fold = platform === 'win32' || platform === 'darwin'
  const norm = (s: string) => (fold ? p.normalize(s).toLowerCase() : p.normalize(s))
  const rel = p.relative(norm(parent), norm(child))
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel))
}

/** `\\server\share\…`, `\\?\…` and `//server/…` are never accepted as a place to open or write. */
export function isUncPath(p: string): boolean {
  return /^(\\\\|\/\/)/.test(p)
}
