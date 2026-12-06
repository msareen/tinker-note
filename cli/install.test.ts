import { describe, expect, test } from 'bun:test'
import path from 'node:path'
import {
  AGENT_IDS,
  agentSpecs,
  detectAgents,
  isEphemeralInstall,
  jsonHasServer,
  launchSpec,
  mergeMcpJson,
  parseAgentList,
  parseSelection,
  removeMcpJson,
  removeTomlServer,
  tomlHasServer,
  upsertTomlServer,
  type InstallEnv,
} from './install'

const entry = { command: '/usr/bin/node', args: ['/opt/cli/dist/tinker-note-cli.js', 'mcp'] }

describe('mergeMcpJson', () => {
  test('creates mcpServers in a missing file', () => {
    const r = mergeMcpJson(null, 'tinkernote', entry, false)
    expect(r.status).toBe('added')
    expect(JSON.parse(r.text)).toEqual({ mcpServers: { tinkernote: entry } })
  })

  test('preserves other keys, other servers and 4-space indentation', () => {
    const original = JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }, null, 4) + '\n'
    const r = mergeMcpJson(original, 'tinkernote', entry, false)
    expect(r.status).toBe('added')
    const data = JSON.parse(r.text)
    expect(data.theme).toBe('dark')
    expect(data.mcpServers.other).toEqual({ command: 'x' })
    expect(data.mcpServers.tinkernote).toEqual(entry)
    expect(r.text).toContain('\n    "theme"')
  })

  test('leaves an existing entry alone unless forced', () => {
    const original = JSON.stringify({ mcpServers: { tinkernote: { command: 'old' } } })
    expect(mergeMcpJson(original, 'tinkernote', entry, false)).toEqual({ text: original, status: 'exists' })
    const forced = mergeMcpJson(original, 'tinkernote', entry, true)
    expect(forced.status).toBe('updated')
    expect(JSON.parse(forced.text).mcpServers.tinkernote).toEqual(entry)
  })

  test('refuses a file that is not a JSON object', () => {
    expect(() => mergeMcpJson('[1,2]', 'tinkernote', entry, false)).toThrow()
    expect(() => mergeMcpJson('{ nope', 'tinkernote', entry, false)).toThrow()
  })

  test('remove drops only our entry', () => {
    const original = JSON.stringify({ a: 1, mcpServers: { tinkernote: entry, other: {} } })
    const r = removeMcpJson(original, 'tinkernote')
    expect(r.status).toBe('removed')
    expect(JSON.parse(r.text)).toEqual({ a: 1, mcpServers: { other: {} } })
    expect(jsonHasServer(r.text, 'tinkernote')).toBe(false)
    expect(removeMcpJson(r.text, 'tinkernote').status).toBe('absent')
    expect(removeMcpJson(null, 'tinkernote').status).toBe('absent')
  })
})

describe('Codex TOML', () => {
  const winSpec = { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\Users\\A B\\cli.js', 'mcp'] }
  const config = [
    'model = "gpt-5"',
    '',
    '[mcp_servers.node_repl]',
    'command = "node_repl.exe"',
    '',
    '[mcp_servers.node_repl.env]',
    'X = "1"',
    '',
  ].join('\n')

  test('appends a table, leaving the rest untouched, with escaped Windows paths', () => {
    const r = upsertTomlServer(config, 'tinkernote', winSpec, false)
    expect(r.status).toBe('added')
    expect(r.text.startsWith(config.trimEnd())).toBe(true)
    expect(r.text).toContain('[mcp_servers.tinkernote]\ncommand = "C:\\\\Program Files\\\\nodejs\\\\node.exe"')
    expect(r.text).toContain('args = ["C:\\\\Users\\\\A B\\\\cli.js", "mcp"]')
    expect(tomlHasServer(r.text, 'tinkernote')).toBe(true)
  })

  test('replaces only our table (and its sub-tables) when forced', () => {
    const withOurs = upsertTomlServer(config, 'tinkernote', winSpec, false).text + '\n[mcp_servers.tinkernote.env]\nY = "2"\n\n[profiles.x]\nz = 1\n'
    expect(upsertTomlServer(withOurs, 'tinkernote', winSpec, false).status).toBe('exists')
    const r = upsertTomlServer(withOurs, 'tinkernote', { command: 'node', args: ['cli.js', 'mcp'] }, true)
    expect(r.status).toBe('updated')
    expect(r.text).not.toContain('Y = "2"')
    expect(r.text).toContain('[profiles.x]\nz = 1')
    expect(r.text).toContain('[mcp_servers.node_repl.env]\nX = "1"')
    expect(r.text.match(/\[mcp_servers\.tinkernote\]/g)?.length).toBe(1)
  })

  test('remove restores the original', () => {
    const added = upsertTomlServer(config, 'tinkernote', winSpec, false).text
    const r = removeTomlServer(added, 'tinkernote')
    expect(r.status).toBe('removed')
    expect(r.text).toBe(config)
    expect(removeTomlServer(config, 'tinkernote').status).toBe('absent')
  })

  test('keeps CRLF line endings', () => {
    const crlf = config.replace(/\n/g, '\r\n')
    const r = upsertTomlServer(crlf, 'tinkernote', winSpec, false)
    expect(r.text.includes('\n') && !/[^\r]\n/.test(r.text)).toBe(true)
  })
})

describe('launchSpec', () => {
  test('an installed CLI is launched by absolute runtime + script path', () => {
    const s = launchSpec('/usr/lib/node_modules/@msareen/tinker-note-cli/dist/tinker-note-cli.js', '/usr/bin/node', 'linux', '/tmp')
    expect(s).toEqual({
      command: '/usr/bin/node',
      args: ['/usr/lib/node_modules/@msareen/tinker-note-cli/dist/tinker-note-cli.js', 'mcp'],
      viaNpx: false,
    })
  })

  test('an npx cache path falls back to npx (via cmd on Windows)', () => {
    const p = 'C:\\Users\\a\\AppData\\Local\\npm-cache\\_npx\\abc\\node_modules\\@msareen\\tinker-note-cli\\dist\\tinker-note-cli.js'
    expect(isEphemeralInstall(p, 'C:\\Temp')).toBe(true)
    expect(launchSpec(p, 'node.exe', 'win32', 'C:\\Temp')).toEqual({
      command: 'cmd',
      args: ['/c', 'npx', '-y', '@msareen/tinker-note-cli', 'mcp'],
      viaNpx: true,
    })
    expect(launchSpec('/tmp/bunx-501-x/cli.js', 'bun', 'darwin', '/tmp').command).toBe('npx')
  })
})

describe('agent selection', () => {
  test('parseAgentList accepts names, aliases and all', () => {
    expect(parseAgentList('claude,cursor')).toEqual(['claude-code', 'cursor'])
    expect(parseAgentList('gemini-cli, desktop')).toEqual(['gemini', 'claude-desktop'])
    expect(parseAgentList('all')).toEqual([...AGENT_IDS])
    expect(() => parseAgentList('vscode')).toThrow(/unknown agent/)
  })

  test('parseSelection: Enter keeps defaults, numbers pick, bad input throws', () => {
    expect(parseSelection('', ['codex'])).toEqual(['codex'])
    expect(parseSelection('1, 3 5', [])).toEqual(['claude-code', 'codex', 'gemini'])
    expect(parseSelection('none', ['codex'])).toEqual([])
    expect(parseSelection('all', [])).toEqual([...AGENT_IDS])
    expect(() => parseSelection('9', [])).toThrow()
    expect(() => parseSelection('x', [])).toThrow()
  })

  function fakeEnv(present: string[], platform: NodeJS.Platform = 'linux', onPath: string[] = []): InstallEnv {
    const home = '/home/u'
    const set = new Set(present.map((p) => path.join(home, p)))
    return {
      home,
      platform,
      env: {},
      exists: (p) => set.has(p),
      readdir: () => [],
      onPath: (c) => onPath.includes(c),
    }
  }

  test('detects agents from their global folders or a CLI on PATH', () => {
    const found = detectAgents(fakeEnv(['.cursor', '.codex'], 'linux', ['gemini']))
    expect(found).toEqual({ 'claude-code': false, 'claude-desktop': false, codex: true, cursor: true, gemini: true })
  })

  test('Claude Desktop on Windows uses the MSIX package folder when present', () => {
    const e: InstallEnv = {
      ...fakeEnv([], 'win32'),
      env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      readdir: () => ['Microsoft.Foo', 'Claude_pzs8sxrjxfjjc'],
    }
    expect(agentSpecs(e)['claude-desktop'].configFile).toBe(
      path.join('C:\\Users\\u\\AppData\\Local', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json')
    )
  })
})
