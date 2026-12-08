/**
 * `tinkernote install` / `uninstall`: registers the local stdio MCP server
 * (`tinkernote mcp`) and the bundled agent skill with the coding agents found
 * on this machine.
 *
 * The API key is never written into an agent's config. The registered command
 * reads it from the CLI's own `~/.tinker-cli/config.env` (or `TINKER_TOKEN`),
 * so there's one copy of the secret, at mode 600.
 *
 * Pure helpers (JSON/TOML merging, launch-command selection, detection with an
 * injectable environment) are exported for tests; the CLI does the prompting
 * and output.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export const SERVER_NAME = 'tinkernote'
export const SKILL_NAME = 'tinkernote'
export const PACKAGE_NAME = '@msareen/tinker-note-cli'

export type AgentId = 'claude-code' | 'claude-desktop' | 'codex' | 'cursor' | 'gemini'
export const AGENT_IDS: readonly AgentId[] = ['claude-code', 'claude-desktop', 'codex', 'cursor', 'gemini']

/** Everything detection and path resolution read from the machine, injectable for tests. */
export interface InstallEnv {
  home: string
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  exists: (p: string) => boolean
  /** Lists a directory's entry names, or [] if it can't be read. */
  readdir: (p: string) => string[]
  /** True when the named command resolves on PATH. */
  onPath: (cmd: string) => boolean
}

export function realInstallEnv(): InstallEnv {
  return {
    home: os.homedir(),
    platform: process.platform,
    env: process.env,
    exists: (p) => fs.existsSync(p),
    readdir: (p) => {
      try {
        return fs.readdirSync(p)
      } catch {
        return []
      }
    },
    onPath: (cmd) => {
      const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' })
      return r.status === 0
    },
  }
}

export interface AgentSpec {
  id: AgentId
  label: string
  /** File holding the MCP server registration. */
  configFile: string
  format: 'json' | 'toml'
  /** Directory the skill is installed into, if the agent supports skills. */
  skillDir?: string
  /** Paths whose existence means the agent is installed. */
  markers: string[]
  /** CLI binary whose presence on PATH also means the agent is installed. */
  bin?: string
}

function codexHome(e: InstallEnv): string {
  return e.env.CODEX_HOME || path.join(e.home, '.codex')
}

/**
 * Claude Desktop's config directory. The Windows Store (MSIX) build keeps
 * `%APPDATA%\Claude` virtualized under its package folder, so writing the real
 * `%APPDATA%` path would be invisible to it.
 */
function claudeDesktopDir(e: InstallEnv): string {
  if (e.platform === 'win32') {
    const appData = e.env.APPDATA || path.join(e.home, 'AppData', 'Roaming')
    const localAppData = e.env.LOCALAPPDATA || path.join(e.home, 'AppData', 'Local')
    const packages = path.join(localAppData, 'Packages')
    const pkg = e.readdir(packages).find((n) => /^Claude_/i.test(n))
    if (pkg && !e.exists(path.join(appData, 'Claude'))) {
      return path.join(packages, pkg, 'LocalCache', 'Roaming', 'Claude')
    }
    return path.join(appData, 'Claude')
  }
  if (e.platform === 'darwin') return path.join(e.home, 'Library', 'Application Support', 'Claude')
  return path.join(e.env.XDG_CONFIG_HOME || path.join(e.home, '.config'), 'Claude')
}

export function agentSpecs(e: InstallEnv): Record<AgentId, AgentSpec> {
  const desktopDir = claudeDesktopDir(e)
  const localAppData = e.env.LOCALAPPDATA || path.join(e.home, 'AppData', 'Local')
  return {
    'claude-code': {
      id: 'claude-code',
      label: 'Claude Code',
      configFile: path.join(e.home, '.claude.json'),
      format: 'json',
      skillDir: path.join(e.home, '.claude', 'skills', SKILL_NAME),
      markers: [path.join(e.home, '.claude'), path.join(e.home, '.claude.json')],
      bin: 'claude',
    },
    'claude-desktop': {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      configFile: path.join(desktopDir, 'claude_desktop_config.json'),
      format: 'json',
      markers:
        e.platform === 'win32'
          ? [desktopDir, path.join(localAppData, 'AnthropicClaude')]
          : e.platform === 'darwin'
            ? [desktopDir, '/Applications/Claude.app']
            : [desktopDir],
    },
    codex: {
      id: 'codex',
      label: 'Codex',
      configFile: path.join(codexHome(e), 'config.toml'),
      format: 'toml',
      skillDir: path.join(codexHome(e), 'skills', SKILL_NAME),
      markers: [codexHome(e)],
      bin: 'codex',
    },
    cursor: {
      id: 'cursor',
      label: 'Cursor',
      configFile: path.join(e.home, '.cursor', 'mcp.json'),
      format: 'json',
      markers: [path.join(e.home, '.cursor')],
    },
    gemini: {
      id: 'gemini',
      label: 'Gemini CLI',
      configFile: path.join(e.home, '.gemini', 'settings.json'),
      format: 'json',
      skillDir: path.join(e.home, '.gemini', 'skills', SKILL_NAME),
      markers: [path.join(e.home, '.gemini')],
      bin: 'gemini',
    },
  }
}

/** Which agents look installed: a marker path exists, or the agent's CLI is on PATH. */
export function detectAgents(e: InstallEnv): Record<AgentId, boolean> {
  const specs = agentSpecs(e)
  const found = {} as Record<AgentId, boolean>
  for (const id of AGENT_IDS) {
    const s = specs[id]
    found[id] = s.markers.some((m) => e.exists(m)) || (!!s.bin && e.onPath(s.bin))
  }
  return found
}

/** Parses `--agent a,b` / `all`. Throws on an unknown name. */
export function parseAgentList(value: string): AgentId[] {
  const names = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  if (names.includes('all')) return [...AGENT_IDS]
  const aliases: Record<string, AgentId> = { claude: 'claude-code', desktop: 'claude-desktop', 'gemini-cli': 'gemini' }
  const ids = names.map((n) => aliases[n] ?? n)
  const bad = ids.filter((n) => !(AGENT_IDS as readonly string[]).includes(n))
  if (bad.length) throw new Error(`unknown agent "${bad[0]}" (expected ${AGENT_IDS.join(', ')} or all)`)
  return [...new Set(ids)] as AgentId[]
}

/**
 * Parses the interactive selection answer: empty keeps `current`, otherwise a
 * comma/space separated list of 1-based numbers (or `all` / `none`).
 */
export function parseSelection(answer: string, current: AgentId[]): AgentId[] {
  const a = answer.trim().toLowerCase()
  if (!a) return current
  if (a === 'all') return [...AGENT_IDS]
  if (a === 'none') return []
  const picked = new Set<AgentId>()
  for (const tok of a.split(/[\s,]+/).filter(Boolean)) {
    const n = Number(tok)
    if (!Number.isInteger(n) || n < 1 || n > AGENT_IDS.length) throw new Error(`"${tok}" is not one of 1-${AGENT_IDS.length}`)
    picked.add(AGENT_IDS[n - 1])
  }
  return AGENT_IDS.filter((id) => picked.has(id))
}

// ---------------------------------------------------------------------------
// Launch command
// ---------------------------------------------------------------------------

export interface LaunchSpec {
  command: string
  args: string[]
  /** True when registered through npx (each launch resolves the package). */
  viaNpx: boolean
}

/** True when the CLI is running from a throwaway npx/bunx cache rather than an install that stays put. */
export function isEphemeralInstall(scriptPath: string, tmpDir: string = os.tmpdir()): boolean {
  const p = scriptPath.replace(/\\/g, '/').toLowerCase()
  const tmp = tmpDir.replace(/\\/g, '/').toLowerCase()
  return p.includes('/_npx/') || p.includes('/bunx-') || p.includes('/.bun/install/cache/') || (!!tmp && p.startsWith(tmp + '/'))
}

/**
 * The command an agent should spawn. An installed CLI is registered by absolute
 * path to the current runtime and script: no PATH lookup, and no `.cmd` shim
 * (which agents can't spawn on Windows without a shell). From an npx cache
 * that path would vanish, so it's registered as `npx -y <pkg> mcp` instead.
 */
export function launchSpec(scriptPath: string, execPath: string, platform: NodeJS.Platform, tmpDir?: string): LaunchSpec {
  if (isEphemeralInstall(scriptPath, tmpDir)) {
    return platform === 'win32'
      ? { command: 'cmd', args: ['/c', 'npx', '-y', PACKAGE_NAME, 'mcp'], viaNpx: true }
      : { command: 'npx', args: ['-y', PACKAGE_NAME, 'mcp'], viaNpx: true }
  }
  return { command: execPath, args: [scriptPath, 'mcp'], viaNpx: false }
}

// ---------------------------------------------------------------------------
// Config merging (pure)
// ---------------------------------------------------------------------------

export type MergeStatus = 'added' | 'updated' | 'exists' | 'removed' | 'absent'

/** Adds or replaces `mcpServers[name]`, preserving every other key and the file's indentation. */
export function mergeMcpJson(
  text: string | null,
  name: string,
  entry: Record<string, unknown>,
  force: boolean
): { text: string; status: MergeStatus } {
  const data = parseJsonObject(text)
  const servers = (data.mcpServers ?? {}) as Record<string, unknown>
  if (typeof servers !== 'object' || Array.isArray(servers)) throw new Error('"mcpServers" is not an object')
  const had = Object.prototype.hasOwnProperty.call(servers, name)
  if (had && !force) return { text: text ?? '', status: 'exists' }
  data.mcpServers = { ...servers, [name]: entry }
  return { text: stringifyLike(data, text), status: had ? 'updated' : 'added' }
}

export function removeMcpJson(text: string | null, name: string): { text: string; status: MergeStatus } {
  if (text === null) return { text: '', status: 'absent' }
  const data = parseJsonObject(text)
  const servers = data.mcpServers as Record<string, unknown> | undefined
  if (!servers || typeof servers !== 'object' || !(name in servers)) return { text, status: 'absent' }
  const { [name]: _removed, ...rest } = servers
  data.mcpServers = rest
  return { text: stringifyLike(data, text), status: 'removed' }
}

export function jsonHasServer(text: string | null, name: string): boolean {
  if (text === null) return false
  try {
    const servers = parseJsonObject(text).mcpServers as Record<string, unknown> | undefined
    return !!servers && typeof servers === 'object' && name in servers
  } catch {
    return false
  }
}

function parseJsonObject(text: string | null): Record<string, unknown> {
  if (text === null || !text.trim()) return {}
  const data = JSON.parse(text.replace(/^﻿/, '')) as unknown
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('config file is not a JSON object')
  return data as Record<string, unknown>
}

/** Re-serializes with the original file's indentation (2 spaces if unknown) and trailing newline. */
function stringifyLike(data: unknown, original: string | null): string {
  const indentMatch = original?.match(/^[{[]\r?\n([ \t]+)/)
  const indent = indentMatch ? indentMatch[1] : 2
  const eol = original?.includes('\r\n') ? '\r\n' : '\n'
  return JSON.stringify(data, null, indent).replace(/\n/g, eol) + eol
}

const tomlString = (s: string) => JSON.stringify(s) // a TOML basic string accepts JSON's escapes

/**
 * Lines of `[mcp_servers.<name>]` and any `[mcp_servers.<name>.*]` sub-tables:
 * [start, end) ranges over the line array.
 */
function tomlTableRanges(lines: string[], name: string): Array<[number, number]> {
  const own = new RegExp(`^\\s*\\[\\s*mcp_servers\\.(?:"${name}"|${name})(?:\\.[^\\]]+)?\\s*\\]\\s*(#.*)?$`)
  const anyHeader = /^\s*\[/
  const ranges: Array<[number, number]> = []
  for (let i = 0; i < lines.length; i++) {
    if (!own.test(lines[i])) continue
    let j = i + 1
    while (j < lines.length && !anyHeader.test(lines[j])) j++
    ranges.push([i, j])
    i = j - 1
  }
  return ranges
}

export function tomlHasServer(text: string | null, name: string): boolean {
  return text !== null && tomlTableRanges(text.split(/\r?\n/), name).length > 0
}

/** Adds or replaces the `[mcp_servers.<name>]` table in a Codex `config.toml`, leaving the rest byte-for-byte. */
export function upsertTomlServer(
  text: string | null,
  name: string,
  spec: { command: string; args: string[] } | { url: string; headers: Record<string, string> },
  force: boolean
): { text: string; status: MergeStatus } {
  const original = text ?? ''
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const block =
    'url' in spec
      ? [
          `[mcp_servers.${name}]`,
          `url = ${tomlString(spec.url)}`,
          `http_headers = { ${Object.entries(spec.headers)
            .map(([k, v]) => `${tomlString(k)} = ${tomlString(v)}`)
            .join(', ')} }`,
        ]
      : [
          `[mcp_servers.${name}]`,
          `command = ${tomlString(spec.command)}`,
          `args = [${spec.args.map(tomlString).join(', ')}]`,
        ]
  const had = tomlHasServer(text, name)
  if (had && !force) return { text: original, status: 'exists' }
  const lines = had ? removeTomlLines(original.split(/\r?\n/), name) : original.split(/\r?\n/)
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  const out = lines.length ? [...lines, '', ...block] : block
  return { text: out.join(eol) + eol, status: had ? 'updated' : 'added' }
}

export function removeTomlServer(text: string | null, name: string): { text: string; status: MergeStatus } {
  if (text === null || !tomlHasServer(text, name)) return { text: text ?? '', status: 'absent' }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = removeTomlLines(text.split(/\r?\n/), name)
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  return { text: lines.length ? lines.join(eol) + eol : '', status: 'removed' }
}

function removeTomlLines(lines: string[], name: string): string[] {
  const ranges = tomlTableRanges(lines, name)
  const drop = new Set<number>()
  for (const [s, e] of ranges) for (let k = s; k < e; k++) drop.add(k)
  return lines.filter((_, k) => !drop.has(k))
}

// ---------------------------------------------------------------------------
// Applying (I/O)
// ---------------------------------------------------------------------------

export interface StepResult {
  agent: AgentId
  label: string
  kind: 'mcp' | 'skill'
  status: MergeStatus | 'error'
  path: string
  detail?: string
}

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** Backs up an existing file, then writes atomically (tmp + rename) so a crash can't leave half a config. */
function writeConfig(file: string, text: string, original: string | null) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (original !== null) fs.writeFileSync(`${file}.tinkernote.bak`, original)
  const tmp = `${file}.tinkernote.tmp`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}

/**
 * Claude Code owns `~/.claude.json` and rewrites it while running, so a direct
 * edit could be lost. Its own `claude mcp` command is used when it can be
 * spawned without a shell (a native `claude.exe`/binary); otherwise the file
 * is edited directly.
 */
function runClaudeCli(args: string[]): boolean {
  const r = spawnSync('claude', args, { stdio: 'ignore', timeout: 30_000 })
  return !r.error && r.status === 0
}

/**
 * A remote `/mcp` endpoint to register instead of the local stdio server
 * (`install --remote`). The one case where a key is written into an agent's
 * config — HTTP has no other way to carry it — so it must be a `remote-mcp`
 * key, which can't open an end-to-end vault (`cli/mcp/http.ts`).
 */
export interface RemoteSpec {
  url: string
  token: string
}

/** The agent's config entry for a remote server, or `null` when the agent's config file can't express one. */
export function remoteEntry(agent: AgentId, remote: RemoteSpec): Record<string, unknown> | null {
  const headers = { Authorization: `Bearer ${remote.token}` }
  switch (agent) {
    case 'claude-code':
      return { type: 'http', url: remote.url, headers }
    case 'cursor':
      return { url: remote.url, headers }
    case 'gemini':
      return { httpUrl: remote.url, headers }
    case 'codex':
      return { url: remote.url, headers }
    case 'claude-desktop':
      // Its config file only launches local commands; remote servers are added
      // in the app (Settings → Connectors), which needs OAuth — not built yet.
      return null
  }
}

export interface ApplyOptions {
  launch: LaunchSpec
  /** Register this remote endpoint instead of the local stdio server. */
  remote?: RemoteSpec
  skillContent: string
  force: boolean
  dryRun: boolean
  mcp: boolean
  skill: boolean
}

export function installAgent(spec: AgentSpec, o: ApplyOptions): StepResult[] {
  const results: StepResult[] = []
  const base = { agent: spec.id, label: spec.label }

  if (o.mcp) {
    try {
      const original = readOrNull(spec.configFile)
      const remote = o.remote ? remoteEntry(spec.id, o.remote) : undefined
      if (remote === null) {
        results.push({
          ...base,
          kind: 'mcp',
          status: 'error',
          path: spec.configFile,
          detail: `${spec.label} can't use a remote MCP server from its config file; use the local server (install without --remote)`,
        })
        return results
      }
      const entry: Record<string, unknown> =
        remote ??
        (spec.id === 'claude-code'
          ? { type: 'stdio', command: o.launch.command, args: o.launch.args }
          : { command: o.launch.command, args: o.launch.args })
      const merged =
        spec.format === 'toml'
          ? upsertTomlServer(
              original,
              SERVER_NAME,
              o.remote ? { url: o.remote.url, headers: { Authorization: `Bearer ${o.remote.token}` } } : o.launch,
              o.force
            )
          : mergeMcpJson(original, SERVER_NAME, entry, o.force)

      if (!o.dryRun && merged.status !== 'exists') {
        let done = false
        if (spec.id === 'claude-code') {
          if (merged.status === 'updated') runClaudeCli(['mcp', 'remove', '-s', 'user', SERVER_NAME])
          done = runClaudeCli(['mcp', 'add-json', '-s', 'user', SERVER_NAME, JSON.stringify(entry)])
        }
        if (!done) writeConfig(spec.configFile, merged.text, original)
      }
      results.push({ ...base, kind: 'mcp', status: merged.status, path: spec.configFile })
    } catch (err) {
      results.push({ ...base, kind: 'mcp', status: 'error', path: spec.configFile, detail: (err as Error).message })
    }
  }

  if (o.skill && spec.skillDir) {
    const dest = path.join(spec.skillDir, 'SKILL.md')
    try {
      const existing = readOrNull(dest)
      const status: MergeStatus = existing === null ? 'added' : o.force ? 'updated' : 'exists'
      if (!o.dryRun && status !== 'exists') {
        fs.mkdirSync(spec.skillDir, { recursive: true })
        fs.writeFileSync(dest, o.skillContent)
      }
      results.push({ ...base, kind: 'skill', status, path: dest })
    } catch (err) {
      results.push({ ...base, kind: 'skill', status: 'error', path: dest, detail: (err as Error).message })
    }
  }
  return results
}

export function uninstallAgent(spec: AgentSpec, o: { dryRun: boolean; mcp: boolean; skill: boolean }): StepResult[] {
  const results: StepResult[] = []
  const base = { agent: spec.id, label: spec.label }

  if (o.mcp) {
    try {
      const original = readOrNull(spec.configFile)
      const removed =
        spec.format === 'toml' ? removeTomlServer(original, SERVER_NAME) : removeMcpJson(original, SERVER_NAME)
      if (!o.dryRun && removed.status === 'removed') {
        const viaCli = spec.id === 'claude-code' && runClaudeCli(['mcp', 'remove', '-s', 'user', SERVER_NAME])
        if (!viaCli) writeConfig(spec.configFile, removed.text, original)
      }
      results.push({ ...base, kind: 'mcp', status: removed.status, path: spec.configFile })
    } catch (err) {
      results.push({ ...base, kind: 'mcp', status: 'error', path: spec.configFile, detail: (err as Error).message })
    }
  }

  if (o.skill && spec.skillDir) {
    const dest = path.join(spec.skillDir, 'SKILL.md')
    try {
      const present = fs.existsSync(dest)
      if (!o.dryRun && present) {
        fs.rmSync(dest)
        // Only remove the folder if nothing else was put in it.
        if (fs.readdirSync(spec.skillDir).length === 0) fs.rmdirSync(spec.skillDir)
      }
      results.push({ ...base, kind: 'skill', status: present ? 'removed' : 'absent', path: dest })
    } catch (err) {
      results.push({ ...base, kind: 'skill', status: 'error', path: dest, detail: (err as Error).message })
    }
  }
  return results
}
