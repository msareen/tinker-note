/**
 * What the server is willing to serve as an uploaded attachment, and how.
 *
 * Attachments are user-controlled bytes served from the app origin, so the
 * `Content-Type` is **never** taken from `.media.json` (a user can write it) or
 * from the client-declared upload type. It comes from the stored file's
 * extension, through this fixed table. Anything not in the table is served as
 * `application/octet-stream` and as a download, which a browser will not run.
 *
 * (feature/security-hardening, S-03.)
 */

/** Raster images, audio and video: safe to show inline from the app origin. */
const INLINE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
}

/** Served only to the signed-in owner, as a download with a sandbox CSP. */
const OWNER_ONLY_TYPES: Record<string, string> = {
  svg: 'image/svg+xml',
}

export function extensionOf(filename: string): string {
  const i = filename.lastIndexOf('.')
  return i < 0 ? '' : filename.slice(i + 1).toLowerCase()
}

export interface ServedMedia {
  contentType: string
  /** `true` only for raster/audio/video. Everything else is `Content-Disposition: attachment`. */
  inline: boolean
}

/**
 * The type to serve `filename` with, for the **public** blog route: raster
 * images, audio and video only. `null` means "do not serve" (404): SVG and
 * every unknown extension are refused rather than sanitised.
 */
export function publicMediaType(filename: string): ServedMedia | null {
  const type = INLINE_TYPES[extensionOf(filename)]
  return type ? { contentType: type, inline: true } : null
}

/**
 * The type to serve `filename` with, for the owner's authenticated route.
 * SVG keeps its type but is a download; unknown extensions become an opaque
 * download. The browser's `<img src>` still renders an SVG that arrives as an
 * attachment (the disposition only applies to navigation), and an `<img>` never
 * runs the script inside one.
 */
export function ownerMediaType(filename: string): ServedMedia {
  const ext = extensionOf(filename)
  const inline = INLINE_TYPES[ext]
  if (inline) return { contentType: inline, inline: true }
  const ownerOnly = OWNER_ONLY_TYPES[ext]
  if (ownerOnly) return { contentType: ownerOnly, inline: false }
  return { contentType: 'application/octet-stream', inline: false }
}

/**
 * Headers every attachment response carries: no sniffing, a sandbox CSP that
 * disables script and every subresource if the response is ever navigated to,
 * and a download disposition for anything that is not raster/audio/video.
 */
export function mediaSecurityHeaders(served: ServedMedia, filename: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': served.contentType,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
  }
  if (!served.inline) {
    // RFC 6266: an ASCII fallback plus the percent-encoded UTF-8 name.
    const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_')
    headers['Content-Disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
  }
  return headers
}
