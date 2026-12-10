/**
 * `bun run dev [--port N] [--hostname H]`
 *
 * Vite (HMR for the SPA) is the public face on `--port`; the API/SSR server
 * runs behind it on a free local port and Vite proxies `/api`, `/blog`,
 * `/discover`, `/share`, `/mcp` to it. The test recipes keep working as they
 * were: one URL, one `--port`, `ORGANIZER_DIR` taken from the environment.
 */
import { spawn } from 'node:child_process'
import { createServer as createNetServer } from 'node:net'
import { createServer } from 'vite'

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  if (i >= 0) return process.argv[i + 1]
  return process.argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => resolve(port))
    })
  })
}

const port = Number(argValue('--port') ?? process.env.PORT ?? 3000)
const host = argValue('--hostname') ?? '0.0.0.0'
const apiPort = await freePort()

process.env.TINKER_API_PORT = String(apiPort)

const api = spawn(process.execPath, ['--watch', 'server/index.ts', '--port', String(apiPort), '--hostname', '127.0.0.1'], {
  stdio: 'inherit',
  env: { ...process.env, TINKER_VITE_DEV: '1' },
})
api.on('exit', (code) => {
  if (code) console.error(`[dev] API server exited with code ${code}`)
  process.exit(code ?? 0)
})

const vite = await createServer({
  server: { port, host, strictPort: true },
})
await vite.listen()
vite.printUrls()

function stop() {
  api.kill()
  void vite.close().finally(() => process.exit(0))
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
