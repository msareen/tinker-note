const withPWA = require('@ducanh2912/next-pwa').default({
  dest: 'public',
  disable: process.env.NODE_ENV === 'development',
  register: true,
  skipWaiting: true,
  runtimeCaching: [
    // API calls always go to network — never serve stale data or hide outages.
    { urlPattern: /^\/api\//, handler: 'NetworkOnly' },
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
    // Hashed Next assets — immutable, cache-first.
    {
      urlPattern: /^\/_next\/static\//,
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
})

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  turbopack: {},
  env: {
    NEXT_PUBLIC_APP_VERSION: require('./package.json').version,
  },
  // Remote MCP (Phase 3.7): when MCP_PORT is set *at build time* (rewrites are
  // written into the build's routes manifest, so changing it needs a rebuild,
  // not just a restart), /mcp is forwarded to
  // `tinkernote mcp --http` on this host, so whatever already exposes the app
  // (Cloudflare Tunnel, Tailscale Funnel, LAN) exposes /mcp too, with the same
  // TLS. Unset = no /mcp at all.
  async rewrites() {
    const port = process.env.MCP_PORT
    if (!port || !/^\d+$/.test(port)) return []
    const target = `http://127.0.0.1:${port}`
    return {
      beforeFiles: [
        { source: '/mcp', destination: `${target}/mcp` },
        { source: '/mcp/health', destination: `${target}/mcp/health` },
      ],
    }
  },
}

module.exports = withPWA(nextConfig)
