/**
 * The canonical URL form of an attachment. Persisted in editor DOM state
 * (`node.attrs.src`, `data-media-src`) and round-tripped through markdown, so
 * it is deliberately independent of which backend serves the bytes.
 */
/** The signed-in app's attachment route (the server renderer's default media base too). */
export const MEDIA_ROUTE = '/api/media'
export const MEDIA_URL_PREFIX = `${MEDIA_ROUTE}?path=`

export function mediaUrl(filename: string): string {
  return `${MEDIA_URL_PREFIX}${encodeURIComponent(filename)}`
}

/** `/api/media?path=<f>` → `media://<f>` (the markdown reference form), or null. */
export function mediaUrlToRef(url: string): string | null {
  if (!url.startsWith(MEDIA_URL_PREFIX)) return null
  return `media://${decodeURIComponent(url.slice(MEDIA_URL_PREFIX.length))}`
}

/** The bare filename out of a canonical media URL, or null if it isn't one. */
export function mediaFilenameFromUrl(url: string): string | null {
  if (!url.startsWith(MEDIA_URL_PREFIX)) return null
  const q = url.slice(MEDIA_URL_PREFIX.length).split('&')[0]
  try {
    return decodeURIComponent(q)
  } catch {
    return null
  }
}
