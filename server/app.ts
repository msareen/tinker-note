import { Hono } from 'hono'
import { compress } from 'hono/compress'
import { NextRequest } from '@/lib/http'
import { runWithRequest } from '@/lib/requestContext'
import { logError } from '@/lib/logger'
import { gate } from './gate'
import { securityHeaders } from './securityHeaders'
import { enforceBodyLimit, isCrossOriginWrite } from './requestGuards'
import { registerAuthRoutes } from './auth'
import { registerOAuthRoutes } from './oauth'
import { routes } from './routes.generated'
import { blogListPage, blogPostPage, discoverPage, notFoundResponse, sharePage } from './pages/public'
import { SPA_ROUTES, guardPage } from './pages/guards'
import { renderIndex, serveStatic } from './pages/spa'
import { isViteDev } from './pages/assets'

/**
 * The whole web server as one Fetch-API function.
 *
 * Order matters and mirrors the old Next pipeline: request scope -> auth gate
 * -> `/api/auth/*` -> the API route table -> server-rendered public pages ->
 * the optional `/mcp` proxy -> static files -> the SPA shell (or a 404).
 */
export function createApp(): Hono {
  const app = new Hono()

  // Outermost: every response (redirects, 401s, 404s, static files) gets the baseline headers.
  app.use('*', async (c, next) => {
    await next()
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers: securityHeaders(c.req.raw, c.res),
    })
  })

  app.use('*', compress())

  // A cookie-authenticated write must come from this app; a body past its cap is refused unread.
  app.use('*', async (c, next) => {
    if (isCrossOriginWrite(c.req.raw)) return c.json({ error: 'cross-origin-request' }, 403)
    const limited = await enforceBodyLimit(c.req.raw)
    if ('response' in limited) return limited.response
    if (limited.request !== c.req.raw) c.req.raw = limited.request
    await next()
  })

  // Library code (requireAuth, logAudit, getSession) reads the caller's headers
  // and cookies from this request scope instead of passing a Request around.
  app.use('*', (c, next) => runWithRequest(c.req.raw, next))

  app.use('*', async (c, next) => {
    const refusal = await gate(c.req.raw)
    if (refusal) return refusal
    await next()
  })

  registerAuthRoutes(app)
  registerOAuthRoutes(app)

  // ── API: every route.ts, by method ────────────────────────────────────────
  for (const route of routes) {
    const handlers = route.handlers
    for (const [method, handler] of Object.entries(handlers)) {
      if (!handler) continue
      app.on(method, route.path, (c) => handler(new NextRequest(c.req.raw)))
    }
    const allow = Object.keys(handlers).join(', ')
    app.all(route.path, () => new Response(null, { status: 405, headers: { allow } }))
  }

  // Unknown API paths are a plain 404, never the SPA shell.
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

  // ── Public server-rendered pages ──────────────────────────────────────────
  app.get('/discover', () => discoverPage())
  app.get('/blog/:blogSlug', (c) => blogListPage(c.req.param('blogSlug'), c.req.query('page') ?? null))
  app.get('/blog/:blogSlug/*', (c) => {
    const rest = new URL(c.req.url).pathname.split('/').slice(3)
    return blogPostPage(c.req.param('blogSlug'), rest.filter((s) => s !== ''))
  })
  app.get('/share/:token', (c) => sharePage(c.req.param('token')))

  // ── Everything else: static files, then the SPA ───────────────────────────
  app.all('*', async (c) => {
    const request = c.req.raw
    const url = new URL(request.url)
    let pathname = url.pathname

    // Next redirected /editor/ -> /editor; keep that.
    if (pathname.length > 1 && pathname.endsWith('/')) {
      // Collapse leading slashes: `//evil.example/` must not become the
      // protocol-relative `Location: //evil.example` (an open redirect, S-07).
      pathname = pathname.replace(/\/+$/, '').replace(/^\/+/, '/') || '/'
      return c.redirect(pathname + url.search, 308)
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const guarded = await guardPage(request, pathname)
      if (guarded) return guarded

      if (!isViteDev()) {
        const file = serveStatic(request, pathname)
        if (file) return file
      }

      if (SPA_ROUTES.has(pathname)) {
        // In development the Vite server owns index.html; a 204 tells its
        // middleware "the guards passed, serve the shell".
        return isViteDev() ? new Response(null, { status: 204 }) : renderIndex(200, pathname)
      }
    }

    // Unknown page (including /editor/<path>, which is a 404 by design).
    if (isViteDev()) return notFoundResponse()
    if ((request.headers.get('accept') ?? '').includes('text/html')) return renderIndex(404)
    return notFoundResponse()
  })

  app.onError((err, c) => {
    logError(c.req.method, new URL(c.req.url).pathname, undefined, err)
    return c.json({ error: 'Internal Server Error' }, 500)
  })

  return app
}
