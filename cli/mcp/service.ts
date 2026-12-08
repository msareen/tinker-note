/**
 * `tinkernote mcp service install|uninstall|status|logs` — keeps
 * `tinkernote mcp --http` running next to the app, so the app's `/mcp` route
 * has something to forward to. For the **server's** machine, not a user's
 * laptop (a laptop uses the stdio server, which agents start themselves).
 *
 * Supervisors, in order of preference (`--manager` to choose):
 * - **pm2**, if on PATH — the app itself is deployed with pm2.
 * - **systemd** user unit (Linux): `~/.config/systemd/user/tinkernote-mcp.service`.
 * - **launchd** agent (macOS): `~/Library/LaunchAgents/in.tinkernote.mcp.plist`.
 *
 * The service runs the absolute node binary + the absolute CLI bundle, never a
 * shell shim. It holds no credentials: every request brings its own.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export type Manager = 'pm2' | 'systemd' | 'launchd'

export interface ServiceSpec {
  /** Absolute path to the runtime (node). */
  runtime: string
  /** Absolute path to the CLI entry (`dist/tinker-note-cli.js`, or the .ts source under bun). */
  script: string
  host: string
  port: number
  appUrl: string
}

export const SERVICE_NAME = 'tinkernote-mcp'
const LAUNCHD_LABEL = 'in.tinkernote.mcp'

export function serviceArgs(spec: ServiceSpec): string[] {
  return [spec.script, 'mcp', '--http', '--host', spec.host, '--port', String(spec.port), '--app-url', spec.appUrl]
}

export function systemdUnit(spec: ServiceSpec): string {
  const quote = (s: string) => (/[\s"\\]/.test(s) ? `"${s.replace(/(["\\])/g, '\\$1')}"` : s)
  return [
    '[Unit]',
    'Description=tinker-note remote MCP server (tinkernote mcp --http)',
    'After=network.target',
    '',
    '[Service]',
    `ExecStart=${[spec.runtime, ...serviceArgs(spec)].map(quote).join(' ')}`,
    'Restart=on-failure',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}

export function launchdPlist(spec: ServiceSpec): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const args = [spec.runtime, ...serviceArgs(spec)].map((a) => `    <string>${esc(a)}</string>`).join('\n')
  const log = path.join(os.homedir(), 'Library', 'Logs', 'tinkernote-mcp.log')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict>
</plist>
`
}

function onPath(cmd: string): boolean {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' })
  return r.status === 0
}

export function detectManager(): Manager | null {
  if (onPath('pm2')) return 'pm2'
  if (process.platform === 'linux' && onPath('systemctl')) return 'systemd'
  if (process.platform === 'darwin') return 'launchd'
  return null
}

/**
 * Arguments for `spawnSync(..., { shell: true })` on Windows, where a shell is
 * needed to run `pm2.cmd` but splits unquoted arguments on spaces — so a node
 * in `C:\Program Files` or a profile like `C:\Users\First Last` would break.
 * Elsewhere arguments pass through untouched (no shell).
 */
export function shellArgs(args: string[]): string[] {
  if (process.platform !== 'win32') return args
  return args.map((a) => (/^[\w.:\\/=@+-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`))
}

function run(cmd: string, args: string[]): { ok: boolean; output: string } {
  const r = spawnSync(cmd, shellArgs(args), { encoding: 'utf-8', shell: process.platform === 'win32' })
  return { ok: r.status === 0, output: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}

const unitPath = () => path.join(os.homedir(), '.config', 'systemd', 'user', `${SERVICE_NAME}.service`)
const plistPath = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)

export function installService(manager: Manager, spec: ServiceSpec): string {
  switch (manager) {
    case 'pm2': {
      run('pm2', ['delete', SERVICE_NAME])
      const r = run('pm2', ['start', spec.runtime, '--name', SERVICE_NAME, '--', ...serviceArgs(spec)])
      if (!r.ok) throw new Error(`pm2 start failed: ${r.output}`)
      run('pm2', ['save'])
      return `Started under pm2 as "${SERVICE_NAME}" (pm2 save done).`
    }
    case 'systemd': {
      fs.mkdirSync(path.dirname(unitPath()), { recursive: true })
      fs.writeFileSync(unitPath(), systemdUnit(spec))
      run('systemctl', ['--user', 'daemon-reload'])
      const r = run('systemctl', ['--user', 'enable', '--now', `${SERVICE_NAME}.service`])
      if (!r.ok) throw new Error(`systemctl enable failed: ${r.output}`)
      return `Installed ${unitPath()} and started it. To keep it running after logout: loginctl enable-linger ${os.userInfo().username}`
    }
    case 'launchd': {
      fs.mkdirSync(path.dirname(plistPath()), { recursive: true })
      run('launchctl', ['unload', plistPath()])
      fs.writeFileSync(plistPath(), launchdPlist(spec))
      const r = run('launchctl', ['load', '-w', plistPath()])
      if (!r.ok) throw new Error(`launchctl load failed: ${r.output}`)
      return `Installed ${plistPath()} and loaded it.`
    }
  }
}

export function uninstallService(manager: Manager): string {
  switch (manager) {
    case 'pm2':
      run('pm2', ['delete', SERVICE_NAME])
      // --force: plain `pm2 save` refuses to write an empty process list, which
      // would leave this service in the dump for `pm2 resurrect` to bring back.
      run('pm2', ['save', '--force'])
      return `Removed "${SERVICE_NAME}" from pm2.`
    case 'systemd':
      run('systemctl', ['--user', 'disable', '--now', `${SERVICE_NAME}.service`])
      fs.rmSync(unitPath(), { force: true })
      run('systemctl', ['--user', 'daemon-reload'])
      return `Removed ${unitPath()}.`
    case 'launchd':
      run('launchctl', ['unload', '-w', plistPath()])
      fs.rmSync(plistPath(), { force: true })
      return `Removed ${plistPath()}.`
  }
}

export function serviceStatus(manager: Manager): string {
  switch (manager) {
    case 'pm2':
      return run('pm2', ['describe', SERVICE_NAME]).output || 'not running under pm2'
    case 'systemd':
      return run('systemctl', ['--user', 'status', '--no-pager', `${SERVICE_NAME}.service`]).output
    case 'launchd':
      return run('launchctl', ['list', LAUNCHD_LABEL]).output || 'not loaded'
  }
}

export function serviceLogsHint(manager: Manager): { cmd: string; args: string[] } {
  switch (manager) {
    case 'pm2':
      return { cmd: 'pm2', args: ['logs', SERVICE_NAME] }
    case 'systemd':
      return { cmd: 'journalctl', args: ['--user', '-u', `${SERVICE_NAME}.service`, '-f'] }
    case 'launchd':
      return { cmd: 'tail', args: ['-f', path.join(os.homedir(), 'Library', 'Logs', 'tinkernote-mcp.log')] }
  }
}
