/**
 * Throwaway app server for E2E. Port 3097 + an ORGANIZER_DIR under the OS temp dir,
 * passed on the command line so a globally exported ORGANIZER_DIR (from `bun run setup`)
 * can never redirect it to the live vault.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, rmSync, type WriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { BASE, NEXTAUTH_SECRET, PORT, REPO_ROOT, RUN_DIR, VAULT_ROOT } from './config.ts'

/** Refuse anything that could be the live app or vault. Called before every start/reset/rm. */
export function assertSafeTarget(base = BASE, dir = VAULT_ROOT): void {
  const u = new URL(base)
  if (u.port === '3000' || (!u.port && u.protocol === 'http:')) throw new Error(`refusing to target ${base}: port 3000/80 is the live dev instance`)
  if (!['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error(`refusing non-local host ${u.hostname}`)
  const root = resolve(dir)
  const tmp = resolve(tmpdir())
  const inTmp = root.startsWith(tmp + sep)
  if (!inTmp && process.env.E2E_ALLOW_NON_TMP_DIR !== '1') throw new Error(`ORGANIZER_DIR ${root} is not under ${tmp}; set E2E_ALLOW_NON_TMP_DIR=1 only if you are certain it is throwaway`)
  if (/manasvi|\.dev-notes/i.test(root)) throw new Error(`ORGANIZER_DIR ${root} looks like a real vault`)
}

export interface ServerOptions {
  port?: number
  dir?: string
  /** Extra env, e.g. SERVER_VAULT_KEY for server-managed suites. */
  env?: Record<string, string>
  /** Wipe the vault dir first (default true). */
  fresh?: boolean
  /** Build + `bun run start` instead of `bun run dev` (faster per request, slower startup). */
  production?: boolean
}

export class TestServer {
  proc: ChildProcess | null = null
  private ring: string[] = []
  private logStream: WriteStream | null = null
  readonly base: string
  readonly dir: string
  constructor(private opts: ServerOptions = {}) {
    const port = opts.port ?? PORT
    this.base = opts.port ? `http://localhost:${port}` : BASE
    this.dir = resolve(opts.dir ?? VAULT_ROOT)
    assertSafeTarget(this.base, this.dir)
  }

  static newServerVaultKey(): string {
    return randomBytes(32).toString('base64url')
  }

  async isUp(): Promise<boolean> {
    try {
      const r = await fetch(`${this.base}/api/cli-auth`, { signal: AbortSignal.timeout(3000) })
      return r.ok
    } catch {
      return false
    }
  }

  tail(n = 40): string[] {
    return this.ring.slice(-n)
  }

  /** Start (or adopt an already-running throwaway server when E2E_REUSE_SERVER=1). */
  async start(): Promise<void> {
    if (await this.isUp()) {
      if (process.env.E2E_REUSE_SERVER === '1') return
      throw new Error(`something already answers on ${this.base}. Stop it or set E2E_REUSE_SERVER=1 (only if it is YOUR throwaway server with ORGANIZER_DIR=${this.dir}).`)
    }
    if (this.opts.fresh !== false) this.wipe()
    mkdirSync(this.dir, { recursive: true })
    mkdirSync(RUN_DIR, { recursive: true })
    this.logStream = createWriteStream(join(RUN_DIR, 'server.log'), { flags: 'a' })
    const port = String(new URL(this.base).port)
    const env = {
      ...process.env,
      ORGANIZER_DIR: this.dir,
      NEXTAUTH_URL: this.base,
      NEXTAUTH_SECRET,
      ...this.opts.env,
    }
    delete (env as Record<string, unknown>).MCP_PORT
    const args = this.opts.production ? ['run', 'start', '--port', port] : ['run', 'dev', '--port', port]
    this.proc = spawn('bun', args, { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' })
    const sink = (b: Buffer) => {
      const text = b.toString()
      this.logStream?.write(text)
      for (const line of text.split(/\r?\n/)) if (line.trim()) this.ring.push(line)
      if (this.ring.length > 400) this.ring.splice(0, this.ring.length - 400)
    }
    this.proc.stdout?.on('data', sink)
    this.proc.stderr?.on('data', sink)
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      if (this.proc.exitCode !== null) throw new Error(`server exited early (${this.proc.exitCode}):\n${this.tail(15).join('\n')}`)
      if (await this.isUp()) return
      await new Promise((r) => setTimeout(r, 750))
    }
    await this.stop()
    throw new Error(`server did not come up within 180s:\n${this.tail(15).join('\n')}`)
  }

  async stop(): Promise<void> {
    const p = this.proc
    this.proc = null
    if (p?.pid) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' })
      else {
        try { process.kill(-p.pid) } catch { p.kill('SIGTERM') }
      }
    }
    this.logStream?.end()
    this.logStream = null
  }

  /** Delete everything under the vault dir (server stopped or not: callers should prefer restart()). */
  wipe(): void {
    assertSafeTarget(this.base, this.dir)
    if (existsSync(this.dir)) rmSync(this.dir, { recursive: true, force: true })
    mkdirSync(this.dir, { recursive: true })
  }

  /** "Fresh vault dir" per conventions: stop, wipe, start. In-memory caches and rate-limit buckets reset too. */
  async restart(extraEnv?: Record<string, string>): Promise<void> {
    await this.stop()
    await new Promise((r) => setTimeout(r, 500))
    this.opts = { ...this.opts, env: { ...this.opts.env, ...extraEnv }, fresh: true }
    await this.start()
  }
}
