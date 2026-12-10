import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { getCustomization } from '@/lib/customization'
import { DIST_DIR } from './assets'
import { escapeHtml } from './shell'

/** Serves the built SPA: `index.html` with injected config, and static files. */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
}

/** Runtime config the SPA reads from `window.__TINKER_CONFIG__` (replaces server-component props). */
export function clientConfig() {
  const c = getCustomization()
  return {
    appName: c.appName,
    appDescription: c.appDescription,
    loginTagline: c.loginTagline,
    blogTitle: c.blogTitle,
  }
}

/** Safe for inlining inside a <script>. */
function inlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(new RegExp('\\u2028', 'g'), '\\u2028')
    .replace(new RegExp('\\u2029', 'g'), '\\u2029')
}

let indexTemplate: string | null = null

export function resetSpaCache(): void {
  indexTemplate = null
}

export function renderIndex(status = 200, guardedPath?: string): Response {
  if (!indexTemplate) indexTemplate = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8')
  const config = { ...clientConfig(), ...(guardedPath ? { guardedPath } : {}) }
  const html = indexTemplate
    .replace('<!--tinker-config-->', `<script>window.__TINKER_CONFIG__=${inlineJson(config)}</script>`)
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(config.appName)}</title>`)
    .replace('<!--tinker-description-->', `<meta name="description" content="${escapeHtml(config.appDescription)}">`)
  return new Response(html, {
    status,
    headers: { 'content-type': MIME['.html'], 'cache-control': 'no-cache' },
  })
}

function cacheControlFor(rel: string): string {
  if (rel.startsWith('assets/')) return 'public, max-age=31536000, immutable'
  // The service worker and manifest must always be revalidated or an update never lands.
  if (rel === 'sw.js' || rel.startsWith('workbox-') || rel === 'manifest.json') return 'no-cache'
  return 'public, max-age=3600'
}

/** A file from `dist/`, or null. Never serves outside `dist/` and never the HTML shell itself. */
export function serveStatic(request: Request, pathname: string): Response | null {
  let rel: string
  try {
    rel = decodeURIComponent(pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  if (!rel || rel === 'index.html' || rel.startsWith('.')) return null

  const abs = path.resolve(DIST_DIR, rel)
  if (!abs.startsWith(path.resolve(DIST_DIR) + path.sep)) return null

  let stat: fs.Stats
  try {
    stat = fs.statSync(abs)
  } catch {
    return null
  }
  if (!stat.isFile()) return null

  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`
  const headers = new Headers({
    'content-type': MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': cacheControlFor(rel),
    etag,
    'last-modified': stat.mtime.toUTCString(),
  })
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers })
  headers.set('content-length', String(stat.size))
  if (request.method === 'HEAD') return new Response(null, { headers })
  return new Response(Readable.toWeb(fs.createReadStream(abs)) as unknown as ReadableStream, { headers })
}
