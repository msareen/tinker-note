#!/usr/bin/env node
/**
 * tinkernote — headless / LLM-friendly access to a tinker-note vault.
 *
 * Auth: per invocation we mint a short-lived EdDSA JWT assertion signed with an
 * Ed25519 private key (generated in the web app's Settings → API Keys) and send
 * it as `Authorization: Bearer <jwt>`. The server stores only the matching public
 * key, so the private key never leaves this machine.
 *
 * Config (process env, or ~/.tinker-cli/config.env — %USERPROFILE%\.tinker-cli\config.env
 * on Windows; a legacy ./.tinker-cli.env in the current directory still works as a fallback):
 *   TINKER_TOKEN        the `tnk_…` API key from Settings → API Keys; a single
 *                       string packing the server URL, email, key id and
 *                       signing key. Written by `tinkernote auth`.
 *
 * The pre-token vars — TINKER_API_URL / TINKER_EMAIL / TINKER_KEY_ID /
 * TINKER_PRIVATE_KEY — still work when TINKER_TOKEN is absent.
 *
 * Runtime: dependency-free, Node >= 18 (global fetch) or Bun. Published to npm
 * as a `tinkernote` binary; in this repo run it via `bun run cli ...`.
 *
 * The request/auth/sync core lives in `tinker-api.ts` (also importable
 * programmatically as `@msareen/tinker-note-cli/api`) — this file is CLI-only:
 * arg parsing, human-readable/JSON output, and interactive prompts.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  createClient,
  loadConfigFromEnv,
  decodeTinkerToken,
  TOKEN_PREFIX,
  parseEnvFile,
  planSync,
  applySync,
  resolveConflicts,
  markSynced,
  defaultConfigFile,
  TinkerApiError,
  TinkerConfigError,
  type TinkerClient,
  type Config,
  type TreeNode,
  type SyncAction,
  type SyncConflict,
  type SyncCodec,
  type VaultResult,
} from './tinker-api.js'
import { isEnvelope, decryptEnvelope, encryptEnvelope, decodeEnvelopeId, CliCryptoError, type DeviceWrap } from './crypto.js'
import crypto from 'node:crypto'

// ---------------------------------------------------------------------------
// Client (lazy singleton, config from env/.tinker-cli.env)
// ---------------------------------------------------------------------------

let CLIENT: TinkerClient | null = null
/**
 * Lazily builds (and memoizes) the process-wide {@link TinkerClient}, loading
 * config from env/`.tinker-cli.env` on first use.
 * @private
 */
function client(): TinkerClient {
  if (!CLIENT) CLIENT = createClient(loadConfigFromEnv())
  return CLIENT
}

// ---------------------------------------------------------------------------
// E2EE vault support — decrypt on read, encrypt on write, for an encrypted
// vault. A plaintext vault (GET /api/vault -> 404) is untouched, matching
// this whole feature's opt-in-per-user design throughout the app.
// ---------------------------------------------------------------------------

/** Memoized per-process — one `tinkernote` invocation is one short-lived process, so this never goes stale mid-run. */
let VAULT: VaultResult | null | undefined

async function getVaultCached(): Promise<VaultResult | null> {
  if (VAULT !== undefined) return VAULT
  try {
    VAULT = await client().getVault()
  } catch (err) {
    if (err instanceof TinkerApiError && err.status === 404) {
      VAULT = null
    } else {
      throw err
    }
  }
  return VAULT
}

/** Resolves this key's device wrap for the current vault, or throws a clear, actionable error. */
async function requireDeviceCredential(vault: VaultResult): Promise<{ wrap: DeviceWrap; devicePrivateKey: Buffer }> {
  const cfg = client().config
  if (!cfg.x25519PrivateKey) {
    throw new TinkerConfigError(
      'This API key predates vault-decryption support. Regenerate it in Settings → API Keys ' +
        '(with the vault unlocked), then run `tinkernote auth` again with the new key.'
    )
  }
  const wrap = vault.wraps.devices[cfg.keyId]
  if (!wrap) {
    throw new TinkerConfigError(
      'This key has no wrap for this vault — it was revoked, or the vault was rotated since this key ' +
        'was minted. Regenerate the key in Settings → API Keys.'
    )
  }
  return { wrap, devicePrivateKey: cfg.x25519PrivateKey }
}

/** Decrypts `content` when it's an envelope; returns it unchanged for a plaintext vault. */
async function decryptIfNeeded(content: string): Promise<string> {
  if (!isEnvelope(content)) return content
  const vault = await getVaultCached()
  if (!vault) return content // shouldn't happen (an envelope implies a vault), but never corrupt-return
  const { wrap, devicePrivateKey } = await requireDeviceCredential(vault)
  try {
    return decryptEnvelope(content, devicePrivateKey, wrap)
  } catch (err) {
    if (err instanceof CliCryptoError) throw new TinkerConfigError(`Failed to decrypt ${'—'} ${err.message}`)
    throw err
  }
}

/**
 * Encrypts `plaintext` for `notePath` when the vault is encrypted; returns
 * it unchanged for a plaintext vault. Reuses the note's existing envelope id
 * when overwriting (read first — this process has no session to remember it
 * across invocations, unlike the browser's `lib/crypto/recordIds.ts`), or
 * mints a fresh one for a new note. Also reports whether the note already
 * existed, so the caller can skip `write()`'s own POST-then-409-fallback
 * probe (already answered by the same read).
 */
async function encryptIfNeeded(plaintext: string, notePath: string): Promise<{ content: string; exists: boolean }> {
  const vault = await getVaultCached()
  if (!vault) return { content: plaintext, exists: false }
  const { wrap, devicePrivateKey } = await requireDeviceCredential(vault)

  let id: string
  let exists: boolean
  try {
    const existing = await client().read(notePath)
    exists = true
    id = isEnvelope(existing.content) ? decodeEnvelopeId(existing.content) : crypto.randomUUID()
  } catch (err) {
    if (err instanceof TinkerApiError && err.status === 404) {
      exists = false
      id = crypto.randomUUID()
    } else {
      throw err
    }
  }

  const content = encryptEnvelope(plaintext, devicePrivateKey, wrap, id, vault.gen)
  return { content, exists }
}

/**
 * {@link SyncCodec} for `sync`'s diff/transfer paths — the same decrypt/encrypt
 * logic as `cat`/`write`, just shaped to the interface `planSync`/`applySync`
 * expect. Passed unconditionally: both helpers already pass plaintext through
 * unchanged for a plaintext vault, so `sync` needs no separate branch for it.
 */
const syncCodec: SyncCodec = {
  decrypt: (content) => decryptIfNeeded(content),
  encrypt: async (plaintext, remotePath) => (await encryptIfNeeded(plaintext, remotePath)).content,
}

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

const JSON_OUT = process.argv.includes('--json')

/**
 * Writes `message` to stderr and exits the process with `code`. Never returns.
 *
 * Under `--json` the message is emitted as a JSON object instead of prose, so
 * a script or agent parsing the documented machine-readable output still gets
 * something parseable on the path that matters most — the failing one. It goes
 * to stderr either way, keeping stdout clean for real output.
 * @private
 */
function fail(message: string, code: number, extra?: Record<string, unknown>): never {
  if (JSON_OUT) {
    process.stderr.write(JSON.stringify({ ok: false, error: message, ...extra }, null, 2) + '\n')
  } else {
    process.stderr.write(message + '\n')
  }
  process.exit(code)
}

/**
 * Chooses between human-readable output (`human()`, run for its side effect)
 * and machine-readable JSON (`data`, printed via `JSON.stringify`), based on
 * the global `--json` flag.
 * @private
 */
function out(human: () => void, data: unknown) {
  if (JSON_OUT) {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n')
  } else {
    human()
  }
}

/**
 * Pretty-prints a vault tree to stdout, indented by depth. If `filter` is
 * given, only prints nodes on the path to/from that filter path.
 * @private
 */
function printTree(nodes: TreeNode[], filter?: string, indent = '') {
  for (const node of nodes) {
    if (!filter || node.path === filter || node.path.startsWith(filter + '/') || filter.startsWith(node.path + '/') || filter === '') {
      const marker = node.type === 'folder' ? '📁' : '  '
      process.stdout.write(`${indent}${marker} ${node.path}\n`)
    }
    if (node.children?.length) {
      printTree(node.children, filter, indent + '  ')
    }
  }
}

/**
 * Reads all of stdin and returns it as a UTF-8 string. Used by `write` when
 * content is piped in rather than passed via `--content`/`--from-file`.
 * @private
 */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf-8')
}

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------

/**
 * Splits argv into positional args and `--flag [value]` pairs. A flag takes
 * the next token as its value unless that token itself looks like a flag
 * (`/^--[a-zA-Z]/`) — this keeps values starting with `---` (YAML frontmatter)
 * or negative numbers from being mistaken for flags. `--json` is dropped
 * (handled globally via `JSON_OUT`, not per-command).
 * @private
 */
function parseArgs(argv: string[]) {
  const positionals: string[] = []
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      if (key === 'json') continue
      const next = argv[i + 1]
      // Use a real-flag test (/^--[a-zA-Z]/) so that values starting with
      // `---` (YAML frontmatter) or negative numbers aren't mistaken for flags.
      if (next !== undefined && !/^--[a-zA-Z]/.test(next)) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    } else {
      positionals.push(a)
    }
  }
  return { positionals, flags }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const HELP = `tinkernote — programmatic access to your tinker-note vault

USAGE
  tinkernote <command> [args] [--json]
  (in the tinker-note repo, run it as: bun run cli <command> [args])

COMMANDS
  auth                    Interactively write ~/.tinker-cli/config.env
                            (aliases: login, init)
      --file <path>       Write to a different env file instead
  whoami                  Verify auth and print the configured account

  ls [path]               List the vault tree (optionally under <path>)
  tree                    List the full vault tree
  cat <path>              Print a note's contents (alias: read)
  write <path> [opts]     Create or update a note
      --content <text>    Content from a string
      --from-file <file>  Content from a local file
      --update            Force update (PUT) of an existing note
      (stdin)             Content piped via stdin
  rm <path>               Delete a note (moves to the recycle bin)
  mv <old> <new>          Rename or move a note or folder
  mkdir <path>            Create a folder
  rmdir <path>            Delete an empty folder
  search <query>          Full-text and filename search

  sync <local> [remote]   Two-way sync with a local directory. A file new on
                            one side transfers. A file that changed on BOTH
                            sides is listed, not synced — you choose. Sync
                            never deletes, on either side.
      -l, --local <dir>   Same as the <local> positional
      -r, --remote <dir>  Same as the [remote] positional — scope the sync to
                            one vault subfolder (default: the whole vault).
                            Remembered in <local>/.sync-track, so later runs
                            can omit it.
      --dry-run           Show the planned changes without applying them
      --yes               Skip the confirmation prompt (for scripts). Applies
                            to safe transfers only — conflicts are still left
                            for you to decide.
      --prefer <side>     Settle every conflict without prompting:
                            local | server. Discards the losing version.

  skill install [opts]    Install the bundled agent skill, which teaches an
                            LLM to drive this CLI
      --agent <name>      claude | codex | all (default: claude)
      --project           Install into ./.claude/skills, not the home directory
      --force             Overwrite an existing install
  skill print             Print the bundled SKILL.md to stdout

  version                 Show the installed version (aliases: -v, --version)
  help                    Show this help (aliases: -h, --help)

GLOBAL FLAGS
  --json                  Emit machine-readable JSON, for scripting and LLMs.
                            Also skips sync's confirmation prompt (like --yes).

CONFIG
  Read from the environment first, then ~/.tinker-cli/config.env
  (%USERPROFILE%\\.tinker-cli\\config.env on Windows), then ./.tinker-cli.env in
  the current directory as a per-directory fallback.

  TINKER_TOKEN            The tnk_… API key from Settings → API Keys.
                            Run \`tinkernote auth\` to save it.

  Read only when TINKER_TOKEN is unset (pre-token setups):
  TINKER_API_URL          Base URL of the server
  TINKER_EMAIL            Account the key belongs to
  TINKER_KEY_ID           Key id from Settings → API Keys
  TINKER_PRIVATE_KEY      Inline PEM (\\n-escaped) or a path to a .pem file

EXAMPLES
  tinkernote ls
  tinkernote write notes/idea.md --content "# Idea\\n\\nthoughts..."
  echo "# Daily log" | tinkernote write journal/today.md
  tinkernote cat notes/idea.md --json
  tinkernote sync ~/notes work --dry-run
  tinkernote sync -l ~/notes -r work --dry-run

  npx @msareen/tinker-note-cli skill install                # for Claude Code
  npx @msareen/tinker-note-cli skill install --agent all    # ...and Codex too
  bunx @msareen/tinker-note-cli skill install               # same, via Bun

PROGRAMMATIC ACCESS
  To script from Node/TypeScript instead of shelling out, import the same
  request/sync logic directly:

  import { createClient, loadConfigFromEnv } from '@msareen/tinker-note-cli/api'

  See the README's "Programmatic usage" section.
`

/**
 * `ls`/`tree` command — lists the vault tree, optionally filtered to a path.
 * @public
 */
async function cmdLs(args: string[]) {
  const { positionals } = parseArgs(args)
  const filter = positionals[0]
  const data = await client().listTree()
  out(() => printTree(data.tree ?? [], filter), data)
}

/**
 * `cat`/`read` command — prints a note's raw content to stdout.
 * @public
 */
async function cmdCat(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: cat <path>', 2)
  const data = await client().read(p)
  const decrypted = await decryptIfNeeded(data.content ?? '')
  out(() => {
    // Only add the trailing newline if the note lacks one — appending
    // unconditionally makes `cat | write` grow the file on every round trip.
    process.stdout.write(decrypted.endsWith('\n') || decrypted === '' ? decrypted : decrypted + '\n')
  }, { ...data, content: decrypted })
}

/**
 * `write` command — creates or updates a note. Content comes from
 * `--content`, `--from-file`, or stdin (in that priority order); `--update`
 * forces a PUT instead of the default create-then-fallback-to-update.
 * @public
 */
async function cmdWrite(args: string[]) {
  const { positionals, flags } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: write <path> [--content <text> | --from-file <file> | (stdin)]', 2)

  // A flag given without a value parses as `true` — catch it here rather than
  // silently falling through to stdin (`write x.md --content --json` used to
  // truncate the note).
  for (const key of ['content', 'from-file'] as const) {
    if (flags[key] === true) fail(`--${key} requires a value`, 2)
  }

  let content: string
  if (typeof flags.content === 'string') {
    content = flags.content
  } else if (typeof flags['from-file'] === 'string') {
    content = fs.readFileSync(path.resolve(flags['from-file']), 'utf-8')
  } else if (!process.stdin.isTTY) {
    content = await readStdin()
    // Closed stdin (cron, systemd, CI, `< /dev/null`) is indistinguishable
    // from an empty pipe, and writing the empty result silently truncates the
    // note. Require the caller to say they meant it.
    if (content === '') {
      fail(
        `refusing to write empty content to ${p} — stdin was empty.\n` +
          `If you meant to blank the note, pass --content "" explicitly.`,
        2
      )
    }
  } else {
    fail('no content: pass --content, --from-file, or pipe via stdin', 2)
  }

  const { content: toSend, exists } = await encryptIfNeeded(content, p)
  const { created, body } = await client().write(p, toSend, { forceUpdate: !!flags.update || exists })
  out(() => process.stdout.write(`${created ? 'created' : 'updated'} ${p}\n`), body)
}

/**
 * `rm` command — deletes a note (moves it to the recycle bin server-side).
 * @public
 */
async function cmdRm(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: rm <path>', 2)
  const data = await client().remove(p)
  out(() => process.stdout.write(`deleted ${p}\n`), data)
}

/**
 * `mv` command — renames or moves a note or folder.
 * @public
 */
async function cmdMv(args: string[]) {
  const { positionals } = parseArgs(args)
  const [oldPath, newPath] = positionals
  if (!oldPath || !newPath) fail('usage: mv <old> <new>', 2)
  const data = await client().move(oldPath, newPath)
  out(() => process.stdout.write(`moved ${oldPath} -> ${newPath}\n`), data)
}

/**
 * `mkdir` command — creates a folder.
 * @public
 */
async function cmdMkdir(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: mkdir <path>', 2)
  const data = await client().mkdir(p)
  out(() => process.stdout.write(`created folder ${p}\n`), data)
}

/**
 * `rmdir` command — deletes an empty folder.
 * @public
 */
async function cmdRmdir(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: rmdir <path>', 2)
  const data = await client().rmdir(p)
  out(() => process.stdout.write(`deleted folder ${p}\n`), data)
}

/**
 * `search` command — full-text + filename search across the vault, printing
 * matching paths and lines.
 * @public
 */
/** Flattens the file tree to `.md` leaf paths, matching `lib/fileSystem.ts#buildFileTree`'s scope. */
function flattenMdPaths(nodes: TreeNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (n.type === 'file' && n.path.endsWith('.md')) out.push(n.path)
    if (n.children) out.push(...flattenMdPaths(n.children))
  }
  return out
}

/**
 * Local fallback for an encrypted vault, where `GET /api/search` 409s (the
 * server can't grep ciphertext). Fetches the tree, decrypts each note, and
 * matches line-by-line — deliberately mirroring `lib/noteCache.ts#searchNotes`'s
 * logic (case-insensitive substring match per line, plus a filename match
 * when no line matches) so the CLI and the browser's local search agree.
 */
async function localSearch(q: string): Promise<{ results: { path: string; matches: { line: number; text: string }[] }[] }> {
  const tree = await client().listTree()
  const paths = flattenMdPaths(tree.tree ?? [])
  const lowerQuery = q.toLowerCase()
  const results: { path: string; matches: { line: number; text: string }[] }[] = []

  for (const p of paths) {
    let content: string
    try {
      const data = await client().read(p)
      content = await decryptIfNeeded(data.content ?? '')
    } catch {
      continue // a note that vanished or failed to decrypt is skipped, not fatal to the whole search
    }

    const matches: { line: number; text: string }[] = []
    content.split('\n').forEach((line, i) => {
      if (line.toLowerCase().includes(lowerQuery)) matches.push({ line: i + 1, text: line.trim() })
    })
    const name = p.split('/').pop() ?? p
    if (name.toLowerCase().includes(lowerQuery) && matches.length === 0) {
      matches.push({ line: 0, text: p })
    }
    if (matches.length > 0) results.push({ path: p, matches })
  }
  return { results }
}

async function cmdSearch(args: string[]) {
  const { positionals } = parseArgs(args)
  const q = positionals[0]
  if (!q) fail('usage: search <query>', 2)

  let data: { results: { path: string; matches: { line: number; text: string }[] }[] }
  try {
    data = await client().search(q)
  } catch (err) {
    if (err instanceof TinkerApiError && err.status === 409) {
      data = await localSearch(q)
    } else {
      throw err
    }
  }

  out(() => {
    const results = data.results ?? []
    if (!results.length) {
      process.stdout.write('no matches\n')
      return
    }
    for (const r of results) {
      process.stdout.write(`${r.path}\n`)
      for (const m of r.matches ?? []) {
        process.stdout.write(`  ${m.line}: ${m.text}\n`)
      }
    }
  }, data)
}

// ---------------------------------------------------------------------------
// sync — two-way sync between the vault and a local directory
// ---------------------------------------------------------------------------

/**
 * Formats a unix-seconds timestamp as `YYYY-MM-DD HH:MM:SS` (UTC), or an
 * em-dash for `undefined`.
 * @private
 */
function fmtTime(sec?: number): string {
  return sec === undefined ? '—' : new Date(sec * 1000).toISOString().replace('T', ' ').slice(0, 19)
}

/**
 * Formats a byte count as KB with one decimal, plus the exact bytes.
 *
 * KB alone is the readable unit but it hides the differences that matter here:
 * notes are small, so two files can differ and still both round to `0.0 KB`
 * — a size column that can't tell them apart is worse than none, since the
 * whole point is to show evidence the reader can act on.
 * @private
 */
function fmtKb(bytes?: number): string {
  return bytes === undefined ? '—' : `${(bytes / 1024).toFixed(1)} KB (${bytes} B)`
}

/** Renders a fixed-width table from a header row and body rows. @private */
function formatTable(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cols: string[]) => cols.map((c, i) => c.padEnd(widths[i])).join('  ')
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n')
}

/**
 * Renders the unambiguous actions — a file new on one side, or identical on
 * both with a stale timestamp. Nothing here can lose content.
 * @private
 */
function formatSyncTable(actions: SyncAction[]): string {
  return formatTable(
    ['ACTION', 'PATH', 'LOCAL', 'REMOTE'],
    actions.map((a) => [
      `${a.kind} (${a.reason})`,
      a.path,
      fmtTime(a.localMtime),
      fmtTime(a.remoteMtime),
    ])
  )
}

/**
 * Renders the divergent files, with both sizes and both timestamps, so the
 * decision is made on visible evidence rather than on a timestamp comparison
 * the tool performed out of sight.
 * @private
 */
function formatConflictTable(conflicts: SyncConflict[]): string {
  return formatTable(
    ['PATH', 'LOCAL SIZE', 'SERVER SIZE', 'LOCAL MODIFIED', 'SERVER MODIFIED'],
    conflicts.map((c) => [
      c.path,
      fmtKb(c.localSize),
      fmtKb(c.remoteSize),
      fmtTime(c.localMtime),
      fmtTime(c.remoteMtime),
    ])
  )
}

/**
 * Asks which copy of a diverged file should win. Skipping is the default on a
 * bare Enter: leaving both copies intact is always recoverable, overwriting
 * one of them is not.
 * @private
 */
async function askConflict(c: SyncConflict): Promise<'local' | 'server' | 'skip'> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    for (;;) {
      const answer = (
        await new Promise<string>((resolve) =>
          rl.question(`  ${c.path} — keep [l]ocal, [s]erver, or [Enter] to skip? `, resolve)
        )
      )
        .trim()
        .toLowerCase()
      if (answer === '') return 'skip'
      if (answer === 'l' || answer === 'local') return 'local'
      if (answer === 's' || answer === 'server') return 'server'
      process.stdout.write('  Please answer l, s, or Enter to skip.\n')
    }
  } finally {
    rl.close()
  }
}

/**
 * Prompts `question` on the TTY and resolves `true` for a y/yes answer.
 * Refuses (via {@link fail}) when stdin isn't a TTY, since there's no one to
 * answer non-interactively — callers must pass `--yes` instead.
 * @private
 */
async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    fail(`${question}\nRefusing to proceed without a terminal — pass --yes to confirm non-interactively.`, 2)
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise<string>((resolve) => rl.question(`${question} `, resolve))
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

/**
 * `sync` command — two-way sync between a local directory and the vault (or a
 * subfolder of it).
 *
 * Files new on one side transfer automatically. Files that exist on both sides
 * with different content are **never** resolved automatically: they are listed
 * with both sizes and both timestamps and left for an explicit decision, at
 * the prompt or via `--prefer`. `--yes` approves the safe transfers only — it
 * is not a licence to overwrite a diverged note.
 * @public
 */
async function cmdSync(args: string[]) {
  // sync-only short flags: -l/-r are rewritten to --local/--remote before the
  // shared parseArgs sees them, so they're captured as flags (not positionals)
  // without adding short-flag parsing to every other command.
  const expanded = args.map((a) => (a === '-l' ? '--local' : a === '-r' ? '--remote' : a))
  const { positionals, flags } = parseArgs(expanded)
  const localDirArg = (typeof flags.local === 'string' ? flags.local : undefined) ?? positionals[0]
  if (!localDirArg) {
    fail(
      'usage: sync <local-dir> [remote-dir] | sync -l <local-dir> [-r <remote-dir>]\n' +
        '       [--dry-run] [--yes] [--prefer local|server]',
      2
    )
  }
  const localDir = path.resolve(localDirArg)
  const dryRun = !!flags['dry-run']
  const autoYes = !!flags.yes || JSON_OUT

  const preferRaw = typeof flags.prefer === 'string' ? flags.prefer.toLowerCase() : undefined
  if (preferRaw !== undefined && preferRaw !== 'local' && preferRaw !== 'server') {
    fail(`--prefer must be "local" or "server" (got "${preferRaw}")`, 2)
  }
  const prefer = preferRaw as 'local' | 'server' | undefined

  const explicitRemoteDirRaw =
    (typeof flags.remote === 'string' ? flags.remote : undefined) ?? positionals[1]

  const plan = await planSync(client(), {
    localDir,
    remoteDir: explicitRemoteDirRaw,
    codec: syncCodec,
  })
  const { actions, conflicts, unchanged, uploadCount, downloadCount, touchCount } = plan

  // Exact bytes alongside the KB figure: notes are small enough that KB to one
  // decimal rounds most of them to 0, which is useless to a consumer trying to
  // tell two versions apart.
  const jsonConflicts = conflicts.map((c) => ({
    path: c.path,
    localSizeKb: Number((c.localSize / 1024).toFixed(1)),
    serverSizeKb: Number((c.remoteSize / 1024).toFixed(1)),
    localSizeBytes: c.localSize,
    serverSizeBytes: c.remoteSize,
    localMtime: c.localMtime,
    serverMtime: c.remoteMtime,
  }))

  const jsonSummary = () => ({
    localDir,
    remoteDir: plan.remoteDir || '/',
    dryRun,
    downloaded: downloadCount,
    uploaded: uploadCount,
    touched: touchCount,
    unchanged,
    conflicts: jsonConflicts,
    actions: actions.map((a) => ({
      path: a.path,
      action: `${a.kind} (${a.reason})`,
      localMtime: a.localMtime,
      remoteMtime: a.remoteMtime,
    })),
  })

  if (!JSON_OUT) {
    process.stdout.write(`local:  ${localDir}\nremote: ${plan.remoteDir || '/'}\n\n`)
    if (actions.length) {
      process.stdout.write(formatSyncTable(actions) + '\n\n')
    }
    if (conflicts.length) {
      process.stdout.write(
        `${conflicts.length} file(s) changed on both sides — these are NOT synced automatically:\n\n` +
          formatConflictTable(conflicts) +
          '\n\n'
      )
    }
    if (!actions.length && !conflicts.length) {
      process.stdout.write('Nothing to sync — everything is up to date.\n')
    }
  }

  if (dryRun) {
    out(
      () =>
        process.stdout.write(
          `[dry-run] ${downloadCount} to download, ${uploadCount} to upload, ` +
            `${conflicts.length} conflict(s), ${unchanged} unchanged\n`
        ),
      jsonSummary()
    )
    return
  }

  if (actions.length && !autoYes) {
    const proceed = await confirm(`Proceed with ${actions.length} change(s)? [y/N]`)
    if (!proceed) {
      process.stdout.write('Sync cancelled.\n')
      return
    }
  }

  // Conflicts are decided one at a time, never in bulk by default — each one
  // discards a version of a note that nothing else is holding on to.
  let conflictActions: SyncAction[] = []
  let skippedConflicts = conflicts.length
  if (conflicts.length) {
    if (prefer) {
      conflictActions = resolveConflicts(conflicts, () => prefer)
      skippedConflicts = 0
      if (!JSON_OUT) {
        process.stdout.write(`Resolving ${conflicts.length} conflict(s) in favour of ${prefer}.\n`)
      }
    } else if (!JSON_OUT && process.stdin.isTTY) {
      process.stdout.write('Resolve conflicts:\n')
      const picks = new Map<string, 'local' | 'server' | 'skip'>()
      for (const c of conflicts) picks.set(c.path, await askConflict(c))
      conflictActions = resolveConflicts(conflicts, (c) => picks.get(c.path)!)
      skippedConflicts = conflicts.length - conflictActions.length
      process.stdout.write('\n')
    } else if (!JSON_OUT) {
      // No terminal and no stated preference: leave every diverged file alone.
      process.stderr.write(
        `Left ${conflicts.length} conflict(s) untouched — no terminal to ask.\n` +
          `Pass --prefer local|server to resolve them without prompting.\n`
      )
    }
  }

  const outcome = await applySync(client(), [...actions, ...conflictActions], syncCodec)
  // Establish the baseline for the next run. Deliberately after applying and
  // regardless of failures — see markSynced.
  markSynced(localDir, plan.remoteDir)

  // Report what actually transferred, not what was planned — a file can fail
  // without aborting the rest of the batch.
  const summary =
    `${outcome.downloaded} downloaded, ${outcome.uploaded} uploaded, ` +
    `${outcome.touched} timestamp-only, ${unchanged} unchanged` +
    (skippedConflicts ? `, ${skippedConflicts} conflict(s) left unresolved` : '')

  const attempted = actions.length + conflictActions.length
  const applied = {
    downloaded: outcome.downloaded,
    uploaded: outcome.uploaded,
    touched: outcome.touched,
    unresolvedConflicts: skippedConflicts,
  }

  if (outcome.failed.length) {
    if (JSON_OUT) {
      fail(`${outcome.failed.length} of ${attempted} file(s) failed`, 1, {
        ...jsonSummary(),
        ...applied,
        failed: outcome.failed,
      })
    }
    process.stdout.write(`${summary}, ${outcome.failed.length} failed\n\n`)
    process.stderr.write('Failed:\n')
    for (const f of outcome.failed) {
      process.stderr.write(`  ${f.kind} ${f.path}: ${f.error}\n`)
    }
    process.exit(1)
  }

  out(() => process.stdout.write(summary + '\n'), { ...jsonSummary(), ...applied })
}

/**
 * `whoami` command — verifies auth and prints the configured account.
 * @public
 */
async function cmdWhoami() {
  const data = await client().whoami()
  const cliVersion = readVersion()
  out(
    () => {
      process.stdout.write(`authenticated OK as ${data.email} (key ${data.keyId}) @ ${data.apiUrl}\n`)
      // The CLI and the server are versioned independently, so print both.
      process.stdout.write(`cli ${cliVersion} · server ${data.serverVersion ?? 'unknown'}\n`)
    },
    { ...data, cliVersion }
  )
}

// ---------------------------------------------------------------------------
// auth — interactive setup of ./.tinker-cli.env
// ---------------------------------------------------------------------------

/**
 * Escapes a value for storage in the `.tinker-cli.env` file: collapses real
 * newlines to `\n` escapes (round-trips through {@link parseEnvFile}) and
 * strips embedded quotes, which the simple single-pair-strip parser can't
 * round-trip.
 * @private
 */
function envValue(val: string): string {
  return val.replace(/\r?\n/g, '\\n').replace(/"/g, '')
}

/**
 * `auth`/`login`/`init` command — prompts for the single `tnk_…` API key and
 * writes it to `~/.tinker-cli/config.env` (mode 600) by default, or
 * `--file <path>` if given. An existing key at the target is shown masked and
 * kept on Enter, so re-running edits in place.
 * @public
 */
async function cmdAuth(args: string[]) {
  const { flags } = parseArgs(args)
  const target =
    typeof flags.file === 'string' ? path.resolve(process.cwd(), flags.file) : defaultConfigFile()

  // Pre-fill from an existing env file so re-running edits in place.
  const existing = parseEnvFile(target)
  const fileExists = fs.existsSync(target)

  // Buffer lines in a queue so none are dropped — piped input can deliver every
  // line before the next prompt registers its listener, which `rl.question`
  // sequentially would lose. We print prompts ourselves and pull from the queue.
  const rl = readline.createInterface({ input: process.stdin })
  const lineQueue: string[] = []
  const waiters: Array<(line: string) => void> = []
  let closed = false
  rl.on('line', (line) => {
    const w = waiters.shift()
    if (w) w(line)
    else lineQueue.push(line)
  })
  rl.on('close', () => {
    closed = true
    while (waiters.length) waiters.shift()!('')
  })
  const ask = (q: string): Promise<string> => {
    process.stdout.write(q)
    return new Promise((resolve) => {
      if (lineQueue.length) resolve(lineQueue.shift()!)
      else if (closed) resolve('')
      else waiters.push(resolve)
    })
  }

  // The stored key is a secret — never echo it back in full as a default.
  const current = existing.TINKER_TOKEN ?? ''
  const masked = current
    ? `${current.slice(0, TOKEN_PREFIX.length + 4)}…${current.slice(-4)}`
    : ''

  process.stdout.write(
    `tinkernote setup — configuring ${target}\n` +
      (fileExists && current
        ? `(an API key is already saved: ${masked} — press Enter to keep it)\n`
        : '') +
      `Generate one in the web app: Settings → API Keys → Generate key,\n` +
      `then paste it below. It encodes the server, account and signing key.\n\n`
  )

  const answer = (await ask(`API key${masked ? ` [${masked}]` : ''}: `)).trim()
  rl.close()

  const apiKey = answer || current
  if (!apiKey) fail(`\nNo API key provided. Nothing written.`, 2)

  // Fail here rather than on the next command, while the user still has the
  // key on their clipboard.
  let cfg: Config
  try {
    cfg = decodeTinkerToken(apiKey)
  } catch (err) {
    fail(`\n${err instanceof Error ? err.message : String(err)} Nothing written.`, 2)
  }

  const body =
    `# tinkernote configuration — generated by \`tinkernote auth\`.\n` +
    `# Single credential: encodes server URL, account email, key id and\n` +
    `# signing key. Treat it as a password.\n` +
    `TINKER_TOKEN="${envValue(apiKey)}"\n`

  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, body, { mode: 0o600 })
  try {
    fs.chmodSync(target, 0o600)
  } catch {
    /* best effort on platforms without chmod */
  }

  process.stdout.write(`\nWrote ${target} (permissions 600).\n`)
  process.stdout.write(`  server  ${cfg!.apiUrl}\n`)
  process.stdout.write(`  account ${cfg!.email}\n`)
  process.stdout.write(`Verify with: tinkernote whoami\n`)
}

// ---------------------------------------------------------------------------
// version
// ---------------------------------------------------------------------------

/**
 * Reads this package's version from its `package.json`, resolved relative to
 * this file's own location — works both compiled (`dist/tinker-note-cli.js`,
 * package root one level up) and run from source in-repo (`tinker-note-cli.ts`
 * at the package root already).
 * @private
 */
function readVersion(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [path.join(here, 'package.json'), path.join(here, '..', 'package.json')]
  const found = candidates.find((p) => fs.existsSync(p))
  if (!found) return 'unknown'
  try {
    return (JSON.parse(fs.readFileSync(found, 'utf-8')) as { version?: string }).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

// ---------------------------------------------------------------------------
// skill — install/print the bundled agent skill (SKILL.md)
// ---------------------------------------------------------------------------

const SKILL_NAME = 'tinkernote'
const SKILL_AGENTS = ['claude', 'codex', 'all'] as const

/**
 * Locates the bundled `SKILL.md` on disk. Checked relative to this file's own
 * location so it works both compiled (`dist/tinker-note-cli.js`, package root
 * one level up) and run from source in-repo (`tinker-note-cli.ts` at the
 * package root already).
 * @private
 */
function findSkillFile(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.join(here, 'skills', SKILL_NAME, 'SKILL.md'),
    path.join(here, '..', 'skills', SKILL_NAME, 'SKILL.md'),
  ]
  const found = candidates.find((p) => fs.existsSync(p))
  if (!found) fail('bundled skill file not found — package may be corrupt or incomplete', 1)
  return found
}

/**
 * Resolves the `SKILL.md` install directory/directories for the requested
 * agent(s). `project` scopes the Claude target to `./.claude/skills` instead
 * of the user's home directory; Codex skills are always user-level.
 * @private
 */
function agentSkillDirs(agent: (typeof SKILL_AGENTS)[number], project: boolean): string[] {
  const home = os.homedir()
  const dirs: string[] = []
  if (agent === 'claude' || agent === 'all') {
    dirs.push(project ? path.resolve('.claude', 'skills', SKILL_NAME) : path.join(home, '.claude', 'skills', SKILL_NAME))
  }
  if (agent === 'codex' || agent === 'all') {
    const codexHome = process.env.CODEX_HOME || path.join(home, '.codex')
    dirs.push(path.join(codexHome, 'skills', SKILL_NAME))
  }
  return dirs
}

/**
 * `skill install`/`skill print` command — installs the bundled agent skill
 * (teaches an LLM how to use this CLI) into Claude Code's and/or Codex's
 * skill directory, or prints its content to stdout.
 * @public
 */
async function cmdSkill(args: string[]) {
  const [sub, ...rest] = args
  const { flags } = parseArgs(rest)
  const src = findSkillFile()

  if (sub === 'print') {
    process.stdout.write(fs.readFileSync(src, 'utf-8'))
    return
  }
  if (sub !== 'install') {
    fail('usage: skill install [--agent claude|codex|all] [--project] [--force]  |  skill print', 2)
  }

  const agent = typeof flags.agent === 'string' ? flags.agent : 'claude'
  if (!(SKILL_AGENTS as readonly string[]).includes(agent)) {
    fail(`unknown --agent "${agent}" (expected claude, codex, or all)`, 2)
  }
  const project = !!flags.project
  const force = !!flags.force

  const content = fs.readFileSync(src, 'utf-8')
  const results: Array<{ path: string; installed: boolean }> = []
  for (const dir of agentSkillDirs(agent as (typeof SKILL_AGENTS)[number], project)) {
    const dest = path.join(dir, 'SKILL.md')
    if (fs.existsSync(dest) && !force) {
      results.push({ path: dest, installed: false })
      continue
    }
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(dest, content)
    results.push({ path: dest, installed: true })
  }

  out(() => {
    for (const r of results) {
      process.stdout.write(
        r.installed ? `installed: ${r.path}\n` : `skip (exists): ${r.path}  (pass --force to overwrite)\n`
      )
    }
    if (results.some((r) => r.installed)) {
      process.stdout.write('\nStart a new agent session to pick up the skill.\n')
    }
  }, results)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * CLI entry point — dispatches `process.argv` to the matching `cmd*` handler.
 * @public
 */
async function main() {
  const argv = process.argv.slice(2).filter((a) => a !== '--json')
  const command = argv[0]
  const rest = argv.slice(1)

  switch (command) {
    case undefined:
    case 'help':
    case '-h':
    case '--help':
      process.stdout.write(HELP)
      return
    case 'ls':
    case 'tree':
      return cmdLs(rest)
    case 'cat':
    case 'read':
      return cmdCat(rest)
    case 'write':
      return cmdWrite(rest)
    case 'rm':
      return cmdRm(rest)
    case 'mv':
      return cmdMv(rest)
    case 'mkdir':
      return cmdMkdir(rest)
    case 'rmdir':
      return cmdRmdir(rest)
    case 'search':
      return cmdSearch(rest)
    case 'sync':
      return cmdSync(rest)
    case 'whoami':
      return cmdWhoami()
    case 'auth':
    case 'login':
    case 'init':
      return cmdAuth(rest)
    case 'skill':
      return cmdSkill(rest)
    case 'version':
    case '-v':
    case '--version': {
      const version = readVersion()
      return out(() => process.stdout.write(`tinkernote ${version}\n`), { version })
    }
    default:
      fail(`unknown command: ${command}\nRun "bun run cli help" for usage.`, 2)
  }
}

main().catch((err) => {
  if (err instanceof TinkerApiError) {
    return fail(`${err.message} (${err.status})`, 1, { kind: 'api', status: err.status })
  }
  if (err instanceof TinkerConfigError) return fail(err.message, 2, { kind: 'config' })
  fail(err instanceof Error ? err.message : String(err), 1, { kind: 'unknown' })
})
