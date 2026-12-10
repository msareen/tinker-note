import { spawn } from 'node:child_process'
import type { Logger } from '../logger'

/** Starts `cmd args` detached; resolves false if it could not be started (not installed). */
function tryStart(cmd: string, args: string[], cwd: string, verbatim = false): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { cwd, detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: verbatim })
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
 * PowerShell; Terminal.app; the desktop's default terminal on Linux. The folder is passed as the
 * working directory or a single argument, never through a shell, so its name can't inject a command.
 */
export async function openSystemTerminal(dir: string, logger: Logger): Promise<boolean> {
  const candidates: [string, string[]][] =
    process.platform === 'win32'
      ? // Windows Terminal reads `;` as "new tab": a folder name containing one is escaped.
        [['wt.exe', ['-d', dir.replace(/;/g, '\\;')]], ['powershell.exe', ['-NoExit']], ['cmd.exe', ['/K']]]
      : process.platform === 'darwin'
        ? [['open', ['-a', 'Terminal', dir]]]
        : [['x-terminal-emulator', []], ['gnome-terminal', [`--working-directory=${dir}`]], ['konsole', ['--workdir', dir]], ['xfce4-terminal', [`--working-directory=${dir}`]], ['xterm', []]]
  for (const [cmd, args] of candidates) {
    // PowerShell and cmd would share the app's (hidden) console; `start` gives them their own window.
    // Only fixed words go on that command line (the folder is the working directory), so verbatim is safe.
    const started = process.platform === 'win32' && cmd !== 'wt.exe'
      ? await tryStart('cmd.exe', [`/c start "" ${cmd} ${args.join(' ')}`], dir, true)
      : await tryStart(cmd, args, dir)
    if (started) return true
  }
  logger.warn('no system terminal could be started')
  return false
}
