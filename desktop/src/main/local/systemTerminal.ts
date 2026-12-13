import { execFile, spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import path from 'node:path'
import type { Logger } from '../logger'

type Spawn = (cmd: string, args: string[], opts: SpawnOptions) => Pick<ChildProcess, 'once' | 'unref'>

export interface SystemTerminalDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  spawn?: Spawn
  /** Resolves a Windows Terminal app-execution alias (`wt.exe`) to a trusted absolute path, or null. */
  findWindowsTerminal?: (env: NodeJS.ProcessEnv) => Promise<string | null>
}

/** `%SystemRoot%\System32`, from the environment the app was started with (never from the current directory). */
export function windowsSystem32(env: NodeJS.ProcessEnv): string {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32')
}

/** The shells Windows ships, by absolute path: a bare `cmd.exe` would be looked up in the working directory first. */
export function windowsShellPath(name: 'cmd.exe' | 'powershell.exe', env: NodeJS.ProcessEnv): string {
  const sys32 = windowsSystem32(env)
  return name === 'cmd.exe' ? path.win32.join(sys32, 'cmd.exe') : path.win32.join(sys32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

const sameDir = (a: string, b: string) => path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase()

/**
 * Windows Terminal installs as an app-execution alias, not a file in System32, so it has to be found with
 * `where`. `where` also searches its own working directory, so it runs from System32 (never from the notes
 * folder), and only a hit inside the per-user or machine-wide `WindowsApps` folder is believed.
 */
export function findWindowsTerminalAlias(env: NodeJS.ProcessEnv): Promise<string | null> {
  const sys32 = windowsSystem32(env)
  const trustedDirs = [env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps'), env.ProgramFiles && path.win32.join(env.ProgramFiles, 'WindowsApps')].filter((d): d is string => !!d)
  return new Promise((resolve) => {
    try {
      execFile(path.win32.join(sys32, 'where.exe'), ['wt.exe'], { cwd: sys32, env: cleanEnv(env), windowsHide: true, timeout: 5000 }, (err, stdout) => {
        if (err) return resolve(null)
        const hit = String(stdout)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.toLowerCase().endsWith('\\wt.exe') && trustedDirs.some((d) => sameDir(path.win32.dirname(l), d) || path.win32.dirname(l).toLowerCase().startsWith(d.toLowerCase() + '\\')))
        resolve(hit ?? null)
      })
    } catch {
      resolve(null)
    }
  })
}

/** The app's environment for a child: no Electron/test/Node-injection variables, and no implicit "current directory" program lookup. */
export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || k.startsWith('ELECTRON_') || k.startsWith('TINKER_') || k === 'NODE_OPTIONS') continue
    out[k] = v
  }
  out.NoDefaultCurrentDirectoryInExePath = '1'
  return out
}

/** Starts `cmd args` detached in `cwd`; resolves false if it could not be started (not installed). */
function tryStart(spawn: Spawn, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { cwd, env, detached: true, stdio: 'ignore', windowsHide: false })
      child.once('error', () => resolve(false))
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch {
      resolve(false)
    }
  })
}

/**
 * Opens the operating system's own terminal in `dir` (outside the app): Windows Terminal, else
 * PowerShell, else cmd; Terminal.app; the desktop's default terminal on Linux.
 *
 * On Windows every program is started by **absolute path** (System32, or Windows Terminal's
 * WindowsApps alias found from a neutral directory), so a `cmd.exe` planted in the notes folder is never
 * the one that runs; the folder is the child's working directory (and, for Windows Terminal, one
 * separate argument), never part of a command line string, so its name can't inject a command; and
 * `NoDefaultCurrentDirectoryInExePath` stops cmd looking for programs there.
 */
export async function openSystemTerminal(dir: string, logger: Logger, deps: SystemTerminalDeps = {}): Promise<boolean> {
  const platform = deps.platform ?? process.platform
  const env = cleanEnv(deps.env ?? process.env)
  const spawn: Spawn = deps.spawn ?? nodeSpawn
  const candidates: [string, string[]][] = []
  if (platform === 'win32') {
    const wt = await (deps.findWindowsTerminal ?? findWindowsTerminalAlias)(deps.env ?? process.env)
    // Windows Terminal reads `;` as "new tab": a folder name containing one is escaped.
    if (wt) candidates.push([wt, ['-d', dir.replace(/;/g, '\;')]])
    candidates.push([windowsShellPath('powershell.exe', deps.env ?? process.env), ['-NoExit']], [windowsShellPath('cmd.exe', deps.env ?? process.env), ['/K']])
  } else if (platform === 'darwin') {
    candidates.push(['open', ['-a', 'Terminal', dir]])
  } else {
    candidates.push(['x-terminal-emulator', []], ['gnome-terminal', [`--working-directory=${dir}`]], ['konsole', ['--workdir', dir]], ['xfce4-terminal', [`--working-directory=${dir}`]], ['xterm', []])
  }
  for (const [cmd, args] of candidates) {
    if (await tryStart(spawn, cmd, args, dir, env)) return true
  }
  logger.warn('no system terminal could be started')
  return false
}
