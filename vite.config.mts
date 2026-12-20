import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

const root = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }

/** Where the API server listens while `bun run dev` runs (set by scripts/dev.ts). */
const API_PORT = process.env.TINKER_API_PORT ?? '3101'
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`

/** Page URLs the server answers (guards, redirects, SSR). Everything else is the SPA's. */
const SERVER_PAGE = /^\/($|editor$|signup\/complete$|pending$|blog($|\/)|discover$|share\/|share-target$)/
const SPA_GUARDED = /^\/($|editor$|signup\/complete$|pending$)/

/**
 * Dev only. The page guards (login redirect, approval redirect, `/editor/<x>`
 * -> 404) live in the API server. Ask it first; a `204` means "guards passed,
 * serve the shell", anything else (a redirect, a 404) is forwarded as is.
 */
function pageGuards(): Plugin {
  return {
    name: 'tinker-page-guards',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '/'
        const pathname = url.split('?')[0]
        if (req.method !== 'GET' || !(req.headers.accept ?? '').includes('text/html')) return next()
        if (pathname.startsWith('/@') || pathname.startsWith('/src/') || pathname.startsWith('/node_modules/')) return next()
        const isAppPage = SPA_GUARDED.test(pathname) || /^\/(login|register|reset|cli-auth|signup|oauth\/authorize)$/.test(pathname)
        if (!isAppPage && !/^\/editor\//.test(pathname)) return next()
        try {
          const upstream = await fetch(`${API_ORIGIN}${url}`, {
            headers: { cookie: req.headers.cookie ?? '', accept: 'text/html', host: req.headers.host ?? '' },
            redirect: 'manual',
          })
          if (upstream.status === 204 || (upstream.status === 200 && !SPA_GUARDED.test(pathname))) return next()
          res.statusCode = upstream.status
          upstream.headers.forEach((v, k) => {
            if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(k)) res.setHeader(k, v)
          })
          res.end(Buffer.from(await upstream.arrayBuffer()))
        } catch {
          next()
        }
      })
    },
    // Dev never uses the service worker; clear any left over from a production run.
    transformIndexHtml() {
      return [
        {
          tag: 'script',
          children:
            "if('serviceWorker' in navigator){navigator.serviceWorker.getRegistrations().then(function(rs){rs.forEach(function(r){r.unregister();});});if(window.caches){caches.keys().then(function(ks){ks.forEach(function(k){caches.delete(k);});});}}",
          injectTo: 'head-prepend',
        },
      ]
    },
  }
}

/**
 * gray-matter's JavaScript engine runs a `---js` header through `eval`. lib/frontmatter.ts already
 * switches that engine off; this also removes the `eval` from the browser bundle, so the code
 * isn't shipped at all (and rolldown's [EVAL] warning goes). Fails the build if gray-matter
 * changes underneath, rather than silently shipping the eval again.
 */
function grayMatterNoEval(): Plugin {
  const EVAL = 'return eval(str) || {};'
  return {
    name: 'tinker-gray-matter-no-eval',
    transform(code, id) {
      if (!/[\\/]gray-matter[\\/]lib[\\/]engines\.js$/.test(id)) return null
      if (!code.includes(EVAL)) this.error('gray-matter/lib/engines.js changed: its eval line was not found')
      return { code: code.replace(EVAL, 'return {};'), map: null }
    },
  }
}

/**
 * js-yaml 3 (gray-matter's YAML parser) requires `esprima`, a whole JavaScript parser (~150 kB
 * minified), only for its `!!js/function` type. gray-matter uses `safeLoad`/`safeDump`, whose
 * schema has no such type, so the parser is dead weight in the browser. An empty stub stands in;
 * js-yaml already tolerates esprima being absent (its own browser build ships without it).
 */
function noEsprima(): Plugin {
  const STUB = '\0esprima-stub'
  return {
    name: 'tinker-no-esprima',
    apply: 'build',
    // Before Vite's own resolver, which would otherwise find the real package first.
    enforce: 'pre',
    resolveId: (id) => (id === 'esprima' ? STUB : null),
    load: (id) => (id === STUB ? 'export default {}' : null),
  }
}

export default defineConfig({
  root,
  plugins: [
    react(),
    pageGuards(),
    grayMatterNoEval(),
    noEsprima(),
    VitePWA({
      // The manifest is the hand-maintained public/manifest.json (patched by
      // customization/customization.js after the build), so the plugin must
      // neither generate nor inject one.
      manifest: false,
      registerType: 'autoUpdate',
      injectRegister: 'script',
      devOptions: { enabled: false },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // Cache names are versioned so a changed strategy never reads an old shape.
        cacheId: 'tinker-note-v1',
        globPatterns: ['assets/**/*.{js,css,woff2}', 'icons/*.png', 'favicon.ico'],
        navigateFallback: null,
        runtimeCaching: [
          // API calls always go to network — never serve stale data or hide
          // outages. Note content is NOT service-worker cached (AGENTS.md).
          { urlPattern: ({ url }) => url.pathname.startsWith('/api/'), handler: 'NetworkOnly' },
          // App-shell HTML — cached so a cold offline reload still renders.
          {
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'pages',
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 32, maxAgeSeconds: 7 * 24 * 60 * 60 },
            },
          },
          // Hashed build assets — immutable, cache-first.
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/assets/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'next-static',
              expiration: { maxEntries: 256, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
          // Static images / icons / fonts.
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp|ico|woff2?|ttf)$/,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'static-assets' },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: [{ find: /^@\//, replacement: `${root}/` }],
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    outDir: 'dist',
    manifest: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        main: path.join(root, 'index.html'),
        // The tiny script that wakes the server-rendered public pages.
        public: path.join(root, 'src/public/entry.tsx'),
      },
    },
  },
  server: {
    // `bun run dev --port N`: Vite is the public face, the API server sits behind it.
    proxy: Object.fromEntries(
      // `/oauth/authorize` is a page (the SPA's); only the API half of /oauth is proxied.
      ['/api', '/mcp', '/blog', '/discover', '/share', '/share-target', '/oauth/token', '/oauth/register', '/.well-known/oauth-'].map((p) => [
        p,
        { target: API_ORIGIN, changeOrigin: false, xfwd: true },
      ]),
    ),
  },
})
