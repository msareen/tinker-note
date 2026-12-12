import fs from 'node:fs'
import path from 'node:path'
import { app, ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import type { IPty } from 'node-pty'
import { z } from 'zod'
import { Channels } from '../shared/channels'
import { isTrustedSender, type TerminalCreateResult } from '../shared/ipc'
import { createConsent } from './consent'
import type { Logger } from './logger'

const MAX_TERMINALS = 10

/** First of `names` found on PATH (Windows also tries PATHEXT-less names as given). */
function onPath(names: string[]): string | null {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const n of names) for (const d of dirs) {
    const p = path.join(d, n)
    try {
      if (fs.statSync(p).isFile()) return p
    } catch {
      /* not here */
    }
  }
  return null
}

/** The user's shell: PowerShell 7 if installed, else Windows PowerShell; `$SHELL` (login) elsewhere. */
export function defaultShell(): { file: string; args: string[]; name: string } {
  if (process.platform === 'win32') {
    const pwsh = onPath(['pwsh.exe'])
    if (pwsh) return { file: pwsh, args: ['-NoLogo'], name: 'pwsh' }
    const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    return { file: fs.existsSync(ps) ? ps : 'powershell.exe', args: ['-NoLogo'], name: 'powershell' }
  }
  const file = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
  // A login shell on macOS, like Terminal.app, so the user's PATH from their profile is there.
  return { file, args: process.platform === 'darwin' ? ['-l'] : [], name: path.basename(file) }
}

/** The app's environment minus what only matters to Electron or to the app's own tests. */
function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('ELECTRON_') || k.startsWith('TINKER_') || k === 'NODE_OPTIONS') continue
    env[k] = v
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'TinkerNote'
  return env
}

export interface TerminalDeps {
  window: () => BrowserWindow | null
  logger: Logger
  /** Whether a Local location is open (the app is in Local mode, not connected to a server). */
  localOpen: () => boolean
  /** The checked absolute path of a tree path in the open Local location, or null (nothing open / outside it). */
  resolveCwd: (rel: string) => string | null
  /** Where a terminal starts while connected to a server (no Local folder to start in): fixed by the app, never by the page. */
  onlineCwd: () => string
  /** Asks the user, natively, whether a terminal may be opened while connected. Resolves true to allow. */
  confirmOnline: () => Promise<boolean>
}

/**
 * Integrated terminals: a real shell per tab. In Local mode a shell starts in a folder of the open
 * location (the page names it, and it must lie inside). While connected to a server there is no such
 * folder, so the app starts it in the home directory itself, ignoring what the page asked for, and only
 * after the user confirms in a native dialog (once per page session): script that got into a connected
 * page must not be able to open a shell silently. Reloading or switching location ends every shell.
 */
/**
 * node-pty starts every shell through a small helper binary. On macOS the copy inside a packaged app can lose its
 * executable bit on the way (package install, universal merge), and the spawn then fails with the unhelpful
 * "posix_spawnp failed". Restore the bit before the first shell; best effort, a read-only install is left as is.
 */
function ensureSpawnHelperExecutable(): void {
  if (process.platform !== 'darwin' || !app?.isPackaged) return
  const helper = path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'node-pty', 'prebuilds', `darwin-${process.arch}`, 'spawn-helper')
  try {
    if ((fs.statSync(helper).mode & 0o111) === 0) fs.chmodSync(helper, 0o755)
  } catch {
    /* not there or not writable: spawn reports its own error */
  }
}

export function registerTerminals(d: TerminalDeps): { killAll: () => void } {
  // Loaded lazily: a native module, only needed once someone opens a terminal.
  let ptyMod: typeof import('node-pty') | null = null
  const terms = new Map<number, IPty>()
  let next = 1

  const send = (channel: string, payload: unknown) => {
    const win = d.window()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  const trusted = (e: IpcMainEvent | IpcMainInvokeEvent) => isTrustedSender(e.senderFrame?.url)

  const consent = createConsent(d.confirmOnline)

  const killAll = () => {
    consent.reset()
    for (const t of terms.values()) {
      try {
        t.kill()
      } catch {
        /* already gone */
      }
    }
    terms.clear()
  }

  const CreateSchema = z.object({ cwd: z.string().max(4096), cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(500) })
  ipcMain.handle(Channels.termCreate, async (e, raw): Promise<TerminalCreateResult> => {
    if (!trusted(e)) throw new Error('Untrusted sender')
    const opts = CreateSchema.parse(raw)
    if (terms.size >= MAX_TERMINALS) return { ok: false, error: `At most ${MAX_TERMINALS} terminals can be open` }
    let abs: string | null
    if (d.localOpen()) {
      abs = d.resolveCwd(opts.cwd)
      if (!abs) return { ok: false, error: 'Terminals open in a folder of your local notes' }
    } else {
      if (!(await consent.ask())) return { ok: false, error: 'Opening a terminal was cancelled' }
      abs = d.onlineCwd()
    }
    let cwd = abs
    try {
      if (!fs.statSync(abs).isDirectory()) cwd = path.dirname(abs)
    } catch {
      return { ok: false, error: 'That folder no longer exists' }
    }
    try {
      ptyMod ??= await import('node-pty')
      ensureSpawnHelperExecutable()
      const sh = defaultShell()
      const t = ptyMod.spawn(sh.file, sh.args, { name: 'xterm-256color', cols: opts.cols, rows: opts.rows, cwd, env: shellEnv(), useConpty: true })
      const id = next++
      terms.set(id, t)
      t.onData((data) => send(Channels.evTermData, { id, data }))
      t.onExit(({ exitCode }) => {
        terms.delete(id)
        send(Channels.evTermExit, { id, code: exitCode })
      })
      d.logger.info(`terminal ${id} started (${sh.name})`) // never the folder
      return { ok: true, terminal: { id, shell: sh.name, cwd } }
    } catch (err) {
      d.logger.warn(`terminal failed: ${(err as Error).message}`)
      return { ok: false, error: `Could not start a shell: ${(err as Error).message}` }
    }
  })

  const WriteSchema = z.object({ id: z.number().int(), data: z.string().max(1_000_000) })
  ipcMain.on(Channels.termWrite, (e, raw) => {
    if (!trusted(e)) return
    const p = WriteSchema.safeParse(raw)
    if (p.success) terms.get(p.data.id)?.write(p.data.data)
  })

  const ResizeSchema = z.object({ id: z.number().int(), cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(500) })
  ipcMain.on(Channels.termResize, (e, raw) => {
    if (!trusted(e)) return
    const p = ResizeSchema.safeParse(raw)
    if (!p.success) return
    try {
      terms.get(p.data.id)?.resize(p.data.cols, p.data.rows)
    } catch {
      /* exited between the two messages */
    }
  })

  ipcMain.handle(Channels.termKill, (e, raw) => {
    if (!trusted(e)) throw new Error('Untrusted sender')
    const id = z.number().int().parse(raw)
    const t = terms.get(id)
    terms.delete(id)
    try {
      t?.kill()
    } catch {
      /* already gone */
    }
  })

  return { killAll }
}
