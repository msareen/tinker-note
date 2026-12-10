import path from 'node:path'

/**
 * Maps a request path on the `app://` origin to a file under `root`, or null.
 * Traversal (`..`, encoded `..`, backslashes, NUL, absolute paths) can never
 * leave `root`; the caller turns null into a 404.
 */
export function resolveAppFile(root: string, urlPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  const segments = decoded.split('/').filter((s) => s !== '' && s !== '.')
  if (segments.some((s) => s === '..')) return null
  const full = path.resolve(root, ...segments)
  const rel = path.relative(root, full)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  return full
}

/** A path that looks like a file (has an extension) is a real asset request, not a client route. */
export function isAssetPath(urlPath: string): boolean {
  const last = urlPath.split('/').pop() ?? ''
  return /\.[A-Za-z0-9]{1,8}$/.test(last)
}

/** Server routes that exist on the web app but have no meaning inside the desktop shell. */
const SERVER_ONLY = /^\/(blog($|\/)|discover$|share\/|share-target$|mcp($|\/))/
export function isServerOnlyPath(urlPath: string): boolean {
  return SERVER_ONLY.test(urlPath)
}
