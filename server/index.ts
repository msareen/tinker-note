import { createApp } from './app'
import { mcpProxy } from './mcpProxy'
import { setSocketIp } from '@/lib/clientIp'

/**
 * Entry point: `bun server/index.ts [--port N] [--hostname H]`.
 *
 * Environment is identical to the old Next server: `ORGANIZER_DIR`,
 * `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, ... come from the process environment,
 * with `.env.local` filling in what the shell does not set (Bun loads it, and,
 * as with Next, a real environment variable always wins over `.env.local`).
 */
function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  if (i >= 0) return process.argv[i + 1]
  const eq = process.argv.find((a) => a.startsWith(`${name}=`))
  return eq?.slice(name.length + 1)
}

const port = Number(argValue('--port') ?? process.env.PORT ?? 3000)
const hostname = argValue('--hostname') ?? process.env.HOSTNAME_BIND ?? '0.0.0.0'

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error(`Invalid port: ${argValue('--port') ?? process.env.PORT}`)
  process.exit(1)
}

const app = createApp()
const mcp = mcpProxy()

declare const Bun: typeof import('bun')

const server = Bun.serve({
  port,
  hostname,
  // No lower body limit than Next had: the 100 MB media cap is enforced by the
  // upload handler itself, so a 100 MB upload must reach it and a larger one
  // must get *its* error, not a connection reset.
  maxRequestBodySize: 512 * 1024 * 1024,
  idleTimeout: 120,
  fetch(request, srv) {
    setSocketIp(request, srv.requestIP(request)?.address)
    if (mcp) {
      const proxied = mcp(request)
      if (proxied) return proxied
    }
    return app.fetch(request)
  },
})

console.log(`tinker-note server listening on http://${hostname === '0.0.0.0' ? 'localhost' : hostname}:${server.port}`)
if (process.env.ORGANIZER_DIR) console.log(`  ORGANIZER_DIR=${process.env.ORGANIZER_DIR}`)

function shutdown() {
  server.stop()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
