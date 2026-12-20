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
 * The request/auth/sync core and the E2EE vault handling live in the repo's
 * shared `connected-lib/src/` (`api.ts`, `vault.ts`, `crypto.ts`), bundled into
 * this package at build time; `tinker-api.ts`
 * re-exports the API as `@msareen/tinker-note-cli/api`. This file is CLI-only:
 * arg parsing, human-readable/JSON output, and interactive prompts. `mcp/` is
 * the local stdio MCP server (`tinkernote mcp`, built as `dist/tinker-mcp.js`)
 * and `install.ts` registers it, plus the skill, with coding agents.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
} from './tinker-api.js'
import { VaultSession } from '../connected-lib/src/vault.js'
import { formatReorder, ReorderError, reorderInFolder, type ReorderTarget } from '../connected-lib/src/order.js'
import { formatPin, formatPinnedList, listPinned, PinError, setPin } from '../connected-lib/src/pin.js'
import {
  formatPublish,
  formatPublishedList,
  formatRepublish,
  formatUnpublish,
  isRemoteMcpRefusal,
  listPublished,
  publishNote,
  PUBLIC_WARNING,
  REMOTE_PUBLISH_REFUSED,
  republishIfPublished,
  unpublishNote,
} from '../connected-lib/src/blog.js'
import {
  formatReshare,
  formatShare,
  formatSharedList,
  formatUnshare,
  isRemoteShareRefusal,
  listShared,
  REMOTE_SHARE_REFUSED,
  reshareIfShared,
  SHARE_WARNING,
  shareNote,
  unshareNote,
} from '../connected-lib/src/share.js'
import {
  emptyRecycleBin,
  findDeleted,
  formatDeletedList,
  formatEmpty,
  formatPurge,
  formatRestore,
  listDeleted,
  purgeDeleted,
  readDeleted,
  RecycleError,
  REMOTE_PURGE_REFUSED,
  restoreDeleted,
} from '../connected-lib/src/recycle.js'
// Small and dependency-free, so it's bundled into the CLI (unlike the MCP SDK).
import * as svc from './mcp/service.js'
import type { Manager } from './mcp/service.js'
import { browserLogin, normalizeServerUrl, DEFAULT_SERVER, LoginError } from './login.js'
import { runTodo, TODO_HELP } from './todo.js'
import { CREDENTIAL_VARS, clearCredentialFile, hasCredentials } from './logout.js'
import {
  AGENT_IDS,
  agentSpecs,
  detectAgents,
  installAgent,
  launchSpec,
  parseAgentList,
  parseSelection,
  realInstallEnv,
  uninstallAgent,
  type AgentId,
  type StepResult,
} from './install.js'

// ---------------------------------------------------------------------------
// Client + vault session (lazy singletons; config from env, then ~/.tinker-cli/config.env)
// ---------------------------------------------------------------------------

let CLIENT: TinkerClient | null = null
/**
 * Lazily builds (and memoizes) the process-wide {@link TinkerClient}, loading
 * config from env, then `~/.tinker-cli/config.env` (legacy `./.tinker-cli.env`) on first use.
 * @private
 */
function client(): TinkerClient {
  if (!CLIENT) CLIENT = createClient(loadConfigFromEnv())
  return CLIENT
}

let VAULT_SESSION: VaultSession | null = null
/**
 * E2EE support (decrypt on read, encrypt on write, local search) lives in the
 * shared `connected-lib` so the MCP server uses the identical code. One
 * `tinkernote` invocation is one short-lived process, so memoizing is safe.
 * @private
 */
function vault(): VaultSession {
  if (!VAULT_SESSION) VAULT_SESSION = new VaultSession(client())
  return VAULT_SESSION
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
  auth                    Sign in through your browser and write ~/.tinker-cli/config.env
                            (aliases: login, init). The CLI makes its own keys;
                            the browser approves them, and no secret is sent.
      --url <server>      Server to sign in to (default ${DEFAULT_SERVER});
                            e.g. --url http://localhost:3000
      --no-browser        Don't open a browser: print the link, then paste the
                            completion code the page shows (SSH, headless)
      --paste             Paste a tnk_… key from Settings → API Keys instead
      --file <path>       Write to a different env file instead
  logout                  Revoke the saved API key on the server and remove it
                            from ~/.tinker-cli/config.env
      --keep-key          Only forget it locally; the key stays active (e.g.
                            it is also in use on another machine)
      --file <path>       Clear a different env file instead
  whoami                  Verify auth; print the account, the CLI and server
                            versions, and the vault mode

  ls [path]               List the vault tree (optionally under <path>)
  tree [path]             Same as ls
  cat <path>              Print a note's contents (alias: read)
  write <path> [opts]     Create or update a note
      --content <text>    Content from a string (--content "" blanks the note)
      --from-file <file>  Content from a local file
      --update            Force update (PUT) of an existing note
      (stdin)             Content piped via stdin; empty stdin is refused
  rm <path>               Delete a note (moves to the recycle bin)
  mv <old> <new>          Rename or move a note or folder
  reorder <path> <where>  Change a note or folder's place in its folder's
                            sidebar order; prints the new order. <where> is one of:
      --top | --bottom    First or last in the folder
      --position <n>      1-based position (past the end means last)
      --before <path>     Just before a sibling in the same folder
      --after <path>      Just after a sibling in the same folder
  pin <path>              Pin a note or folder (kept at hand in the app's sidebar);
                            prints the pinned list
  unpin <path>            Unpin a note or folder
  pinned                  List pinned notes and folders
  mkdir <path>            Create a folder
  rmdir <path>            Delete an empty folder
  search <query>          Full-text and filename search

  publish <path>          Publish a note on your public blog and print its URL.
                            The copy is PUBLIC and NOT end-to-end encrypted, even
                            if your vault is; asks first. Publishing it again
                            replaces the public copy.
      --title <title>     Post title (default: frontmatter title, then file name)
      --yes               Don't ask (needed in scripts and with --json)
  unpublish <path>        Take a note off your blog (the note stays in the vault)
  published               List published notes and their URLs
                          (\`write\` to a published note also updates its public copy)

  share <path>            Make a share link for a note (an unlisted public page,
                            as the app's "Share link") and print it. The page is
                            PUBLIC and NOT end-to-end encrypted; asks first. A
                            todo is shared as a readable page. Sharing it again
                            keeps the link and refreshes the page.
      --yes               Don't ask (needed in scripts and with --json)
  unshare <path>          Revoke a note's share link (the page stops working)
  shared                  List notes with a share link, and the links
                          (\`write\` and todo edits update a shared note's page;
                          \`rm\` revokes its link, \`mv\` takes it along)

  trash ls                List the recycle bin (deleted notes), newest first
  trash show <ref>        Print a deleted note (decrypted if the vault is)
  trash restore <ref>     Put a deleted note back where it was (a taken path
                            gets a "(restored N)" name)
  trash rm <ref>          Delete a note from the recycle bin for good; asks first
  trash empty             Empty the recycle bin for good; asks first
      --yes               Don't ask (needed in scripts and with --json)
                          <ref> is the id (or its first 8 characters, as \`trash ls\`
                          shows) or the path the note was deleted from.

${TODO_HELP}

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

  install --remote <url>  Connect agents to a server's /mcp endpoint instead
                            (server-managed or unencrypted vaults only)
      --token <tnk_…>     A remote MCP key (or TINKER_REMOTE_TOKEN, or a prompt)
  install [opts]          Set up coding agents: register the local MCP server
                            (\`tinkernote mcp\`) and install the agent skill.
                            Lists the supported agents, pre-selects the ones
                            found on this machine, and asks which to set up.
                            Your API key stays in ~/.tinker-cli/config.env —
                            it is never copied into an agent's config.
      --agent <list>      Skip the prompt: claude-code, claude-desktop, codex,
                            cursor, gemini (comma-separated), or all. Also
                            accepts claude, desktop, gemini-cli
      --yes               Skip the prompt: set up every agent found
      --no-mcp            Only install the skill
      --no-skill          Only register the MCP server
      --force             Replace an existing registration / skill
      --dry-run           Show what would change without writing anything
  uninstall [opts]        Undo install (same --agent/--yes/--dry-run/--no-*)
  mcp                     Run the MCP server on stdio. Agents start this
                            themselves once \`install\` has registered it; you
                            never need to run it by hand. Notes are decrypted
                            here, on your machine — the server never sees the key.
  mcp --http [opts]       Serve the same tools over Streamable HTTP, for the
                            server that hosts the app (the remote /mcp endpoint).
                            Only for server-managed or unencrypted vaults; each
                            request brings its own remote MCP key.
      --port <n>          Default 3100
      --host <addr>       Default 127.0.0.1
      --app-url <url>     The app to call. Default http://127.0.0.1:3000
  mcp service <cmd>       Keep \`mcp --http\` running: install | uninstall |
                            status | logs (pm2, systemd or launchd; pick with
                            --manager). install takes the --http options.

  skill install [opts]    Install only the bundled agent skill, which teaches an
                            LLM to drive this CLI
      --agent <name>      claude | codex | all (default: claude)
      --project           Install into ./.claude/skills, not the home directory
      --force             Overwrite an existing install
  skill print             Print the bundled SKILL.md to stdout

  version                 Show the installed version (aliases: -v, --version)
  help                    Show this help (aliases: -h, --help)

GLOBAL FLAGS
  --json                  Emit machine-readable JSON, for scripting and LLMs.
                            Errors go to stderr as JSON too. Also skips
                            sync's confirmation prompt (like --yes).

CONFIG
  Read from the environment first, then ~/.tinker-cli/config.env
  (%USERPROFILE%\\.tinker-cli\\config.env on Windows), then ./.tinker-cli.env in
  the current directory as a per-directory fallback.

  TINKER_TOKEN            The tnk_… API key. \`tinkernote auth\` saves one;
                            \`tinkernote logout\` revokes and removes it.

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
  tinkernote reorder notes/idea.md --after notes/roadmap.md
  tinkernote pin notes/idea.md
  tinkernote publish posts/hello.md
  tinkernote share notes/idea.md
  tinkernote trash restore notes/idea.md
  tinkernote todo add "Pay rent fri 5pm #home !1"
  tinkernote todo ls --tag home --today
  tinkernote sync ~/notes work --dry-run
  tinkernote sync -l ~/notes -r work --dry-run

  npm i -g @msareen/tinker-note-cli && tinkernote install   # MCP + skill, every agent you pick
  tinkernote install --agent claude-code,cursor --dry-run
  npx @msareen/tinker-note-cli skill install                # skill only, for Claude Code
  npx @msareen/tinker-note-cli skill install --agent all    # ...and Codex too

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
  const decrypted = await vault().decryptIfNeeded(data.content ?? '')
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

  const { created, body } = await vault().writeNote(p, content, { forceUpdate: !!flags.update })
  // A published or shared note's public copy is refreshed too, as the app does on save.
  const republish = created ? null : await republishIfPublished(vault(), p, content)
  const reshare = created ? null : await reshareIfShared(vault(), p, content)
  const lines = [
    { line: formatRepublish(republish), error: !!republish && 'error' in republish },
    { line: formatReshare(reshare), error: !!reshare && 'error' in reshare },
  ]
  out(
    () => {
      process.stdout.write(`${created ? 'created' : 'updated'} ${p}\n`)
      for (const { line, error } of lines) if (line) (error ? process.stderr : process.stdout).write(line + '\n')
    },
    { ...body, ...(republish ? { republish } : {}), ...(reshare ? { reshare } : {}) }
  )
}

/**
 * `publish` command — publishes a note on the user's blog: reads and decrypts
 * it here, asks for confirmation (it becomes public and unencrypted), then
 * sends the plaintext. Same code as the MCP `publish_note` tool.
 * @public
 */
async function cmdPublish(args: string[]) {
  const { positionals, flags } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: publish <path> [--title <title>] [--yes]', 2)
  if (flags.title === true) fail('--title requires a value', 2)
  if (!flags.yes) {
    if (JSON_OUT) fail(`${PUBLIC_WARNING}\nPass --yes to publish with --json.`, 2)
    const { blogUrl } = await listPublished(client())
    if (!(await confirm(`Publish ${p} on ${blogUrl}?\n${PUBLIC_WARNING}\nPublish? [y/N]`))) fail('not published', 1)
  }
  try {
    const result = await publishNote(vault(), p, { title: typeof flags.title === 'string' ? flags.title : undefined })
    out(() => process.stdout.write(formatPublish(result) + '\n'), result)
  } catch (err) {
    if (isRemoteMcpRefusal(err)) fail(REMOTE_PUBLISH_REFUSED, 1)
    throw err
  }
}

/**
 * `unpublish` command — takes a note off the user's blog. Same code as the MCP
 * `unpublish_note` tool.
 * @public
 */
async function cmdUnpublish(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: unpublish <path>', 2)
  const result = await unpublishNote(client(), p)
  out(() => process.stdout.write(formatUnpublish(result) + '\n'), result)
}

/**
 * `published` command — lists published notes with their public URLs. Same
 * code as the MCP `list_published` tool.
 * @public
 */
async function cmdPublished() {
  const list = await listPublished(client())
  out(() => process.stdout.write(formatPublishedList(list) + '\n'), list)
}

/**
 * `share` command — makes or refreshes a note's share link: reads and decrypts
 * it here, asks for confirmation (the page is public and unencrypted), then
 * sends the plaintext. Same code as the MCP `share_note` tool.
 * @public
 */
async function cmdShare(args: string[]) {
  const { positionals, flags } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: share <path> [--yes]', 2)
  if (!flags.yes) {
    if (JSON_OUT) fail(`${SHARE_WARNING}\nPass --yes to share with --json.`, 2)
    if (!(await confirm(`Make a share link for ${p}?\n${SHARE_WARNING}\nShare? [y/N]`))) fail('not shared', 1)
  }
  try {
    const result = await shareNote(vault(), p)
    out(() => process.stdout.write(formatShare(result) + '\n'), result)
  } catch (err) {
    if (isRemoteShareRefusal(err)) fail(REMOTE_SHARE_REFUSED, 1)
    throw err
  }
}

/**
 * `unshare` command — revokes a note's share link. Same code as the MCP
 * `unshare_note` tool.
 * @public
 */
async function cmdUnshare(args: string[]) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail('usage: unshare <path>', 2)
  try {
    const result = await unshareNote(client(), p)
    out(() => process.stdout.write(formatUnshare(result) + '\n'), result)
  } catch (err) {
    if (isRemoteShareRefusal(err)) fail(REMOTE_SHARE_REFUSED, 1)
    throw err
  }
}

/**
 * `shared` command — lists notes with a share link. Same code as the MCP
 * `list_shared` tool.
 * @public
 */
async function cmdShared() {
  const list = await listShared(client())
  out(() => process.stdout.write(formatSharedList(list) + '\n'), list)
}

/**
 * `trash` command — the recycle bin: `ls`, `show`, `restore`, `rm`, `empty`.
 * Same code as the MCP `list_deleted`, `read_deleted`, `restore_deleted`,
 * `purge_deleted` and `empty_recycle_bin` tools. `rm` and `empty` can't be
 * undone, so they ask first (or need `--yes`).
 * @public
 */
async function cmdTrash(args: string[]) {
  const { positionals, flags } = parseArgs(args)
  const [sub = 'ls', ref] = positionals
  const needRef = (usage: string): string => {
    if (!ref) fail(`usage: trash ${usage}`, 2)
    return ref!
  }
  const ask = async (question: string) => {
    if (flags.yes) return
    if (JSON_OUT) fail(`${question}\nPass --yes to do it with --json.`, 2)
    if (!(await confirm(`${question} This cannot be undone. [y/N]`))) fail('nothing deleted', 1)
  }
  try {
    switch (sub) {
      case 'ls':
      case 'list': {
        const notes = await listDeleted(client())
        return out(() => process.stdout.write(formatDeletedList(notes) + '\n'), notes)
      }
      case 'show':
      case 'cat': {
        const note = await readDeleted(vault(), needRef('show <ref>'))
        return out(() => process.stdout.write(note.content), note)
      }
      case 'restore': {
        const result = await restoreDeleted(client(), needRef('restore <ref>'))
        return out(() => process.stdout.write(formatRestore(result) + '\n'), result)
      }
      case 'rm':
      case 'purge': {
        // Resolve first, so the question names exactly what goes.
        const target = findDeleted(await listDeleted(client()), needRef('rm <ref> [--yes]'), { unique: true })
        await ask(`Delete ${target.path} (${target.id.slice(0, 8)}, deleted ${target.deletedAt}) from the recycle bin for good?`)
        const note = await purgeDeleted(client(), target.id)
        return out(() => process.stdout.write(formatPurge(note) + '\n'), note)
      }
      case 'empty': {
        const notes = await listDeleted(client())
        if (notes.length > 0) await ask(`Empty the recycle bin (${notes.length} note${notes.length === 1 ? '' : 's'}) for good?`)
        const result = await emptyRecycleBin(client())
        return out(() => process.stdout.write(formatEmpty(result) + '\n'), result)
      }
      default:
        fail(`unknown trash command "${sub}" (ls, show, restore, rm, empty)`, 2)
    }
  } catch (err) {
    if (err instanceof RecycleError) fail(err.message, 1)
    if (isRemoteMcpRefusal(err)) fail(REMOTE_PURGE_REFUSED, 1)
    throw err
  }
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

const REORDER_USAGE = 'usage: reorder <path> (--top | --bottom | --position <n> | --before <path> | --after <path>)'

/**
 * `reorder` command — moves a note or folder within its folder's manual
 * (sidebar) order and prints the folder's new order.
 * @public
 */
async function cmdReorder(args: string[]) {
  const { positionals, flags } = parseArgs(args)
  // `--top notes/a.md` parses the path as the flag's value; treat it as the path.
  for (const key of ['top', 'bottom'] as const) {
    if (typeof flags[key] === 'string') {
      positionals.unshift(flags[key] as string)
      flags[key] = true
    }
  }
  const p = positionals[0]
  if (!p) fail(REORDER_USAGE, 2)
  for (const key of ['position', 'before', 'after'] as const) {
    if (flags[key] === true) fail(`--${key} requires a value`, 2)
  }
  const chosen = (['top', 'bottom', 'position', 'before', 'after'] as const).filter((k) => flags[k] !== undefined)
  if (chosen.length !== 1) fail(`give exactly one of --top, --bottom, --position, --before or --after\n${REORDER_USAGE}`, 2)

  let target: ReorderTarget
  switch (chosen[0]) {
    case 'top':
    case 'bottom':
      target = { position: chosen[0] }
      break
    case 'position': {
      const n = Number(flags.position)
      if (!Number.isInteger(n) || n < 1) fail('--position must be a whole number, 1 or more', 2)
      target = { position: n }
      break
    }
    case 'before':
      target = { before: flags.before as string }
      break
    default:
      target = { after: flags.after as string }
  }

  try {
    const result = await reorderInFolder(client(), p, target)
    out(() => process.stdout.write(formatReorder(result) + '\n'), result)
  } catch (err) {
    if (err instanceof ReorderError) fail(err.message, 1)
    throw err
  }
}

/**
 * `pin` / `unpin` commands — pin or unpin a note or folder and print the
 * pinned list.
 * @public
 */
async function cmdPin(args: string[], pinned: boolean) {
  const { positionals } = parseArgs(args)
  const p = positionals[0]
  if (!p) fail(`usage: ${pinned ? 'pin' : 'unpin'} <path>`, 2)
  try {
    const result = await setPin(client(), p, pinned)
    out(() => process.stdout.write(formatPin(result) + '\n'), result)
  } catch (err) {
    if (err instanceof PinError) fail(err.message, 1)
    throw err
  }
}

/**
 * `pinned` command — lists pinned notes and folders, in pin order.
 * @public
 */
async function cmdPinned() {
  const items = await listPinned(client())
  out(() => process.stdout.write(formatPinnedList(items) + '\n'), items)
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
async function cmdSearch(args: string[]) {
  const { positionals } = parseArgs(args)
  const q = positionals[0]
  if (!q) fail('usage: search <query>', 2)

  // Server search, or a local decrypt-and-match for an encrypted vault (409).
  const data = await vault().search(q)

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
    codec: vault().syncCodec,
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

  const outcome = await applySync(client(), [...actions, ...conflictActions], vault().syncCodec)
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
  const vaultInfo = await vault().vaultSummary()
  out(
    () => {
      process.stdout.write(`authenticated OK as ${data.email} (key ${data.keyId}) @ ${data.apiUrl}\n`)
      // The CLI and the server are versioned independently, so print both.
      process.stdout.write(`cli ${cliVersion} · server ${data.serverVersion ?? 'unknown'}\n`)
      const how =
        vaultInfo.unlock === 'device'
          ? ', decrypted on this machine'
          : vaultInfo.unlock === 'server'
            ? ', unlocked by the server'
            : ''
      process.stdout.write(`vault: ${vaultInfo.vault}${how}\n`)
    },
    { ...data, cliVersion, ...vaultInfo }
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
 * Writes the single-credential config file (mode 600).
 * @private
 */
function writeTokenConfig(target: string, token: string, cfg: Config) {
  const body =
    `# tinkernote configuration — generated by \`tinkernote auth\`.\n` +
    `# Single credential: encodes server URL, account email, key id and\n` +
    `# signing key. Treat it as a password.\n` +
    `TINKER_TOKEN="${envValue(token)}"\n`

  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, body, { mode: 0o600 })
  try {
    fs.chmodSync(target, 0o600)
  } catch {
    /* best effort on platforms without chmod */
  }

  process.stdout.write(`\nWrote ${target} (permissions 600).\n`)
  process.stdout.write(`  server  ${cfg.apiUrl}\n`)
  process.stdout.write(`  account ${cfg.email}\n`)
}

/**
 * Resolves the credentials saved in `file` alone, ignoring `process.env`, so
 * `logout` revokes the key it is about to delete rather than one set in the
 * environment. Returns `undefined` if the file holds no usable credentials.
 * @private
 */
function configFromFileOnly(file: string): Config | undefined {
  const saved: Record<string, string | undefined> = {}
  for (const k of CREDENTIAL_VARS) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
  try {
    return loadConfigFromEnv({ envFile: file })
  } catch {
    return undefined
  } finally {
    for (const k of CREDENTIAL_VARS) {
      if (saved[k] !== undefined) process.env[k] = saved[k]
    }
  }
}

/**
 * `logout` command — revokes the saved API key on the server, then removes it
 * from `~/.tinker-cli/config.env` (or `--file <path>`). The file is deleted if
 * nothing else is in it. `--keep-key` skips the server step (e.g. the same key
 * is in use on another machine).
 *
 * If the server can't be reached the local copy is **kept**, so the user can
 * retry; forgetting it anyway would leave a working key behind that this
 * machine can no longer revoke.
 * @public
 */
async function cmdLogout(args: string[]) {
  const { flags } = parseArgs(args)
  const explicit = typeof flags.file === 'string'
  const target = explicit ? path.resolve(process.cwd(), flags.file as string) : defaultConfigFile()
  const keepKey = !!flags['keep-key']
  const warnings: string[] = []

  const text = fs.existsSync(target) ? fs.readFileSync(target, 'utf-8') : ''
  const cfg = hasCredentials(text) ? configFromFileOnly(target) : undefined

  let key: 'revoked' | 'already-invalid' | 'kept' | 'none' = 'none'
  if (cfg && keepKey) {
    key = 'kept'
  } else if (cfg) {
    try {
      await createClient(cfg).revokeKey()
      key = 'revoked'
    } catch (err) {
      if (err instanceof TinkerApiError && (err.status === 401 || err.status === 404)) {
        // Already revoked or expired (or the account is no longer approved):
        // nothing left to revoke, so forgetting it is safe.
        key = 'already-invalid'
      } else {
        fail(
          `Couldn't revoke key ${cfg.keyId} on ${cfg.apiUrl}: ` +
            `${err instanceof Error ? err.message : String(err)}\n` +
            `Nothing was removed, so you can retry. To forget it locally anyway, run\n` +
            `\`tinkernote logout --keep-key\` and revoke it in Settings → Manage API Keys.`,
          1,
          { kind: 'revoke', keyId: cfg.keyId }
        )
      }
    }
  } else if (hasCredentials(text)) {
    warnings.push(`The credentials in ${target} couldn't be read, so no key was revoked on the server.`)
  }

  const fileAction = clearCredentialFile(target)

  // A key file referenced by the legacy TINKER_PRIVATE_KEY is the user's own
  // file; point at it rather than deleting it.
  const savedPem = /^\s*TINKER_PRIVATE_KEY\s*=\s*["']?([^"'\n]+)/m.exec(text)?.[1]
  if (savedPem && !savedPem.startsWith('-----')) {
    warnings.push(`The private key file ${savedPem} was not deleted; remove it yourself if you no longer need it.`)
  }
  const envVars = CREDENTIAL_VARS.filter((k) => process.env[k])
  if (envVars.length) {
    warnings.push(`${envVars.join(', ')} ${envVars.length > 1 ? 'are' : 'is'} still set in your environment, so the CLI will keep using it. Unset it in your shell or profile.`)
  }
  const legacy = path.resolve(process.cwd(), '.tinker-cli.env')
  if (!explicit && legacy !== target && fs.existsSync(legacy) && hasCredentials(fs.readFileSync(legacy, 'utf-8'))) {
    warnings.push(`${legacy} also holds credentials. Clear it with: tinkernote logout --file .tinker-cli.env`)
  }

  out(
    () => {
      if (fileAction === 'none') {
        process.stdout.write(`No saved credentials in ${target}.\n`)
      } else {
        if (key === 'revoked') process.stdout.write(`Revoked key ${cfg!.keyId} on ${cfg!.apiUrl}.\n`)
        if (key === 'already-invalid') process.stdout.write(`Key ${cfg!.keyId} was already revoked or expired.\n`)
        if (key === 'kept') process.stdout.write(`Key ${cfg!.keyId} is still active on the server (--keep-key).\n`)
        process.stdout.write(
          fileAction === 'deleted' ? `Deleted ${target}.\n` : `Removed the credentials from ${target}.\n`
        )
        process.stdout.write(`Signed out${cfg ? ` of ${cfg.email}` : ''}.\n`)
      }
      for (const w of warnings) process.stderr.write(`warning: ${w}\n`)
    },
    { ok: true, file: target, fileAction, key, keyId: cfg?.keyId, email: cfg?.email, warnings }
  )
}

/**
 * `auth`/`login`/`init` command. By default signs in through the browser
 * (`cli/login.ts`): the CLI generates its own keys, the signed-in browser
 * approves them at `<server>/cli-auth`, and the CLI writes the token it built
 * to `~/.tinker-cli/config.env` (mode 600), or `--file <path>`. `--paste`
 * keeps the old flow of pasting a `tnk_…` key.
 * @public
 */
async function cmdAuth(args: string[]) {
  const { flags } = parseArgs(args)
  const target =
    typeof flags.file === 'string' ? path.resolve(process.cwd(), flags.file) : defaultConfigFile()
  if (flags.paste) return pasteAuth(target)

  let server: string
  try {
    server = normalizeServerUrl(typeof flags.url === 'string' ? flags.url : DEFAULT_SERVER)
  } catch {
    fail(`Invalid --url: ${String(flags.url)}`, 2)
  }
  // Over SSH the browser runs on another machine, so 127.0.0.1 isn't reachable from it.
  const manual = !!flags['no-browser'] || !!process.env.SSH_CONNECTION || !!process.env.SSH_TTY

  process.stdout.write(`tinkernote auth — signing in to ${server}\n\n`)
  const p = prompter()
  let login
  try {
    login = await browserLogin({ server, manual, ask: p.ask, log: (t) => process.stdout.write(t) })
  } catch (err) {
    if (err instanceof LoginError) fail(`\n${err.message}`, 2)
    throw err
  } finally {
    p.close()
  }

  const cfg = decodeTinkerToken(login.token)
  writeTokenConfig(target, login.token, cfg)
  if (!login.vault) process.stdout.write(`  vault   not encrypted\n`)

  // Confirm the new key works end to end. The config is already written, so a
  // transient failure here is reported, not fatal.
  try {
    await createClient(cfg).whoami()
    process.stdout.write(`Signed in. Verify any time with: tinkernote whoami\n`)
  } catch (err) {
    process.stderr.write(
      `Saved, but the first check against the server failed: ${err instanceof Error ? err.message : String(err)}\n` +
        `Run \`tinkernote whoami\` to retry.\n`
    )
  }
}

/**
 * `auth --paste` — prompts for the single `tnk_…` API key and writes it. An
 * existing key at the target is shown masked and kept on Enter, so
 * re-running edits in place.
 * @private
 */
async function pasteAuth(target: string) {
  // Pre-fill from an existing env file so re-running edits in place.
  const existing = parseEnvFile(target)
  const fileExists = fs.existsSync(target)
  const p = prompter()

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

  const answer = (await p.ask(`API key${masked ? ` [${masked}]` : ''}: `)).trim()
  p.close()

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
  writeTokenConfig(target, apiKey, cfg!)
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
// mcp — the local stdio MCP server
// ---------------------------------------------------------------------------

/**
 * `mcp` command — runs the MCP server on stdio. The server lives in its own
 * bundle (`dist/tinker-mcp.js`; `mcp/server.ts` from source), imported by a
 * computed path so the bundler leaves it out of this file and ordinary
 * commands never load the MCP SDK.
 * @public
 */
async function cmdMcp(args: string[] = []) {
  const { positionals, flags } = parseArgs(args)
  if (positionals[0] === 'service') return cmdMcpService(positionals.slice(1), flags)

  const here = path.dirname(fileURLToPath(import.meta.url))
  const entry = [path.join(here, 'tinker-mcp.js'), path.join(here, 'mcp', 'server.ts')].find((p) => fs.existsSync(p))
  if (!entry) fail('MCP server bundle not found — package may be corrupt or incomplete', 1)
  const mod = (await import(pathToFileURL(entry).href)) as {
    runMcpServer: (o: { version: string }) => Promise<void>
    runMcpHttpServer: (o: { version: string; host?: string; port?: number; appUrl?: string }) => Promise<void>
  }
  if (flags.http) {
    const http = httpFlags(flags)
    await mod.runMcpHttpServer({ version: readVersion(), ...http })
    return
  }
  await mod.runMcpServer({ version: readVersion() })
}

/** `--host`/`--port`/`--app-url` for `mcp --http` and `mcp service install`. @private */
function httpFlags(flags: Record<string, string | boolean>): { host: string; port: number; appUrl: string } {
  const port = typeof flags.port === 'string' ? Number(flags.port) : 3100
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('--port must be a port number', 2)
  const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1'
  const appUrl = typeof flags['app-url'] === 'string' ? flags['app-url'] : 'http://127.0.0.1:3000'
  return { host, port, appUrl }
}

/** `mcp service install|uninstall|status|logs`. @private */
async function cmdMcpService(positionals: string[], flags: Record<string, string | boolean>) {
  const sub = positionals[0]
  const manager = (typeof flags.manager === 'string' ? flags.manager : svc.detectManager()) as Manager | null
  if (manager && !['pm2', 'systemd', 'launchd'].includes(manager)) fail('--manager must be pm2, systemd or launchd', 2)
  if (!manager) fail('No supported service manager found (pm2, systemd, launchd). Install pm2, or run `tinkernote mcp --http` under your own supervisor.', 1)
  switch (sub) {
    case 'install': {
      const spec = { runtime: process.execPath, script: fileURLToPath(import.meta.url), ...httpFlags(flags) }
      const msg = svc.installService(manager, spec)
      out(() => {
        process.stdout.write(`${msg}\n`)
        process.stdout.write(`Listening on http://${spec.host}:${spec.port}/mcp → app ${spec.appUrl}\n`)
        process.stdout.write(`Set MCP_PORT=${spec.port} for the app (it forwards /mcp there), then rebuild and restart it (bun run pm2:update): the forwarding is fixed at build time.\n`)
      }, { manager, ...spec })
      return
    }
    case 'uninstall':
      out(() => process.stdout.write(`${svc.uninstallService(manager)}\n`), { manager, removed: true })
      return
    case 'status':
      out(() => process.stdout.write(`${svc.serviceStatus(manager)}\n`), { manager, status: svc.serviceStatus(manager) })
      return
    case 'logs': {
      const { cmd, args } = svc.serviceLogsHint(manager)
      const { spawnSync } = await import('node:child_process')
      spawnSync(cmd, svc.shellArgs(args), { stdio: 'inherit', shell: process.platform === 'win32' })
      return
    }
    default:
      fail('Usage: tinkernote mcp service <install|uninstall|status|logs> [--manager pm2|systemd|launchd] [--port 3100] [--host 127.0.0.1] [--app-url http://127.0.0.1:3000]', 2)
  }
}

// ---------------------------------------------------------------------------
// install / uninstall — register the MCP server + skill with coding agents
// ---------------------------------------------------------------------------

/** A line-at-a-time prompt that doesn't drop piped input (same approach as `cmdAuth`). @private */
function prompter() {
  const rl = readline.createInterface({ input: process.stdin })
  const queue: string[] = []
  const waiters: Array<(line: string) => void> = []
  let closed = false
  rl.on('line', (line) => {
    const w = waiters.shift()
    if (w) w(line)
    else queue.push(line)
  })
  rl.on('close', () => {
    closed = true
    while (waiters.length) waiters.shift()!('')
  })
  return {
    ask(q: string): Promise<string> {
      process.stdout.write(q)
      return new Promise((resolve) => {
        if (queue.length) resolve(queue.shift()!)
        else if (closed) resolve('')
        else waiters.push(resolve)
      })
    },
    close: () => rl.close(),
  }
}

/**
 * Resolves which agents to act on: `--agent` wins; `--yes`/`--json`/no TTY
 * takes every agent found on this machine; otherwise the user picks from a
 * numbered list with the found ones pre-selected.
 * @private
 */
async function chooseAgents(flags: Record<string, string | boolean>, verb: string): Promise<AgentId[]> {
  if (typeof flags.agent === 'string') {
    try {
      return parseAgentList(flags.agent)
    } catch (err) {
      fail((err as Error).message, 2)
    }
  }
  const env = realInstallEnv()
  const found = detectAgents(env)
  const detected = AGENT_IDS.filter((id) => found[id])
  if (flags.yes || JSON_OUT || !process.stdin.isTTY) return detected

  const specs = agentSpecs(env)
  process.stdout.write(`Which agents should tinkernote ${verb}?\n\n`)
  AGENT_IDS.forEach((id, i) => {
    const mark = found[id] ? '[x]' : '[ ]'
    process.stdout.write(`  ${i + 1}. ${mark} ${specs[id].label.padEnd(15)} ${found[id] ? '(found)' : '(not found)'}\n`)
  })
  process.stdout.write(`\nEnter to accept [x], or type numbers (e.g. 1,3), "all" or "none".\n`)
  const p = prompter()
  try {
    for (;;) {
      const answer = await p.ask('> ')
      try {
        return parseSelection(answer, detected)
      } catch (err) {
        process.stdout.write(`${(err as Error).message}\n`)
      }
    }
  } finally {
    p.close()
  }
}

const STATUS_TEXT: Record<StepResult['status'], string> = {
  added: 'added',
  updated: 'replaced',
  exists: 'already there (--force to replace)',
  removed: 'removed',
  absent: 'not installed',
  error: 'FAILED',
}

/** Prints one line per step, and exits 1 if any step failed. @private */
function reportSteps(results: StepResult[], dryRun: boolean, extra: Record<string, unknown>, footer: string) {
  const failed = results.some((r) => r.status === 'error')
  out(() => {
    if (!results.length) process.stdout.write('Nothing to do: no agents selected.\n')
    for (const r of results) {
      const what = r.kind === 'mcp' ? 'MCP server' : 'skill     '
      process.stdout.write(
        `${r.label.padEnd(15)} ${what}  ${STATUS_TEXT[r.status]}${r.detail ? `: ${r.detail}` : ''}\n${' '.repeat(29)}${r.path}\n`
      )
    }
    if (dryRun) process.stdout.write('\n(dry run — nothing was written)\n')
    else if (footer && results.length) process.stdout.write(`\n${footer}`)
  }, { ok: !failed, dryRun, ...extra, results })
  if (failed) process.exit(1)
}

/**
 * `install` command — registers `tinkernote mcp` and installs the skill for
 * the chosen agents. Offers `auth` first when no API key is configured.
 * @public
 */
async function cmdInstall(args: string[]) {
  const { flags } = parseArgs(args)
  if (flags.remote !== undefined) return cmdInstallRemote(flags)
  const dryRun = !!flags['dry-run']
  const mcp = !flags['no-mcp']
  const skill = !flags['no-skill']

  let configured = true
  try {
    loadConfigFromEnv()
  } catch (err) {
    if (!(err instanceof TinkerConfigError)) throw err
    configured = false
  }
  if (!configured && mcp && !dryRun && process.stdin.isTTY && !JSON_OUT && !flags.yes) {
    process.stdout.write('No API key is configured yet — the MCP server needs one.\n\n')
    await cmdAuth([])
    configured = true
    process.stdout.write('\n')
  }

  const agents = await chooseAgents(flags, 'set up')
  const env = realInstallEnv()
  const specs = agentSpecs(env)
  const launch = launchSpec(fileURLToPath(import.meta.url), process.execPath, process.platform)
  const skillContent = fs.readFileSync(findSkillFile(), 'utf-8')

  const results = agents.flatMap((id) =>
    installAgent(specs[id], { launch, skillContent, force: !!flags.force, dryRun, mcp, skill })
  )

  let footer = 'Restart the agents above (or start a new session) to load tinkernote.\n'
  if (launch.viaNpx) {
    footer += 'Registered via npx, so each start resolves the package first. For faster starts:\n' +
      '  npm i -g @msareen/tinker-note-cli && tinkernote install --force\n'
  }
  if (!configured && mcp) footer += 'No API key is configured yet: run `tinkernote auth` before using the tools.\n'
  reportSteps(results, dryRun, { command: launch.command, args: launch.args, configured }, footer)
}

/**
 * `install --remote <url>` — registers a server's `/mcp` endpoint with the
 * chosen agents instead of the local stdio server. The remote MCP key comes
 * from `--token`, `TINKER_REMOTE_TOKEN`, or a prompt, and is written into each
 * agent's config: for HTTP there's no other way to send it. So it must be a
 * remote MCP key (Settings → Connect coding agents), never one that can open an
 * end-to-end vault — those are refused here, before anything is written.
 * @private
 */
async function cmdInstallRemote(flags: Record<string, string | boolean>) {
  const url = typeof flags.remote === 'string' ? flags.remote.trim() : ''
  if (!/^https?:\/\/[^/]/.test(url)) fail('Usage: tinkernote install --remote <https://your-server/mcp> [--token tnk_…] [--agent …]', 2)
  const dryRun = !!flags['dry-run']
  let token = typeof flags.token === 'string' ? flags.token : process.env.TINKER_REMOTE_TOKEN ?? ''
  if (!token && process.stdin.isTTY && !JSON_OUT) {
    const p = prompter()
    token = (await p.ask('Remote MCP key (tnk_…, from Settings → Connect coding agents): ')).trim()
    p.close()
  }
  if (!token) fail('A remote MCP key is required: --token tnk_… (or TINKER_REMOTE_TOKEN)', 2)
  let cfg
  try {
    cfg = decodeTinkerToken(token)
  } catch (err) {
    fail(err instanceof Error ? err.message : 'Malformed API key', 2)
  }
  if (cfg.x25519PrivateKey) {
    fail(
      'This key can decrypt an end-to-end vault, so it must never be written into an agent config or sent to a server.\n' +
        'Create a remote MCP key in Settings → Connect coding agents instead.',
      2
    )
  }

  const agents = await chooseAgents(flags, 'connect to the remote server')
  const specs = agentSpecs(realInstallEnv())
  const launch = launchSpec(fileURLToPath(import.meta.url), process.execPath, process.platform)
  const results = agents.flatMap((id) =>
    installAgent(specs[id], {
      launch,
      remote: { url, token },
      skillContent: '',
      force: !!flags.force,
      dryRun,
      mcp: true,
      skill: false,
    })
  )
  reportSteps(
    results,
    dryRun,
    { remote: url, email: cfg.email, keyId: cfg.keyId },
    'Restart the agents above to connect. The key is stored in their config files: revoke it in Settings → API Keys if one leaks.\n'
  )
}

/**
 * `uninstall` command — removes what `install` added.
 * @public
 */
async function cmdUninstall(args: string[]) {
  const { flags } = parseArgs(args)
  const dryRun = !!flags['dry-run']
  const agents = await chooseAgents(flags, 'be removed from')
  const specs = agentSpecs(realInstallEnv())
  const results = agents.flatMap((id) =>
    uninstallAgent(specs[id], { dryRun, mcp: !flags['no-mcp'], skill: !flags['no-skill'] })
  )
  reportSteps(results, dryRun, {}, 'Restart the agents above to drop tinkernote.\n')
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
    case 'reorder':
      return cmdReorder(rest)
    case 'pin':
      return cmdPin(rest, true)
    case 'unpin':
      return cmdPin(rest, false)
    case 'pinned':
      return cmdPinned()
    case 'publish':
      return cmdPublish(rest)
    case 'unpublish':
      return cmdUnpublish(rest)
    case 'published':
      return cmdPublished()
    case 'share':
      return cmdShare(rest)
    case 'unshare':
      return cmdUnshare(rest)
    case 'shared':
      return cmdShared()
    case 'trash':
    case 'recycle':
      return cmdTrash(rest)
    case 'todo':
    case 'todos':
      return runTodo(rest, {
        session: vault,
        json: JSON_OUT,
        print: (text) => process.stdout.write(text + '\n'),
        warn: (text) => process.stderr.write(text + '\n'),
        printJson: (data) => process.stdout.write(JSON.stringify(data, null, 2) + '\n'),
        fail,
      })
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
    case 'logout':
      return cmdLogout(rest)
    case 'skill':
      return cmdSkill(rest)
    case 'install':
      return cmdInstall(rest)
    case 'uninstall':
      return cmdUninstall(rest)
    case 'mcp':
      return cmdMcp(rest)
    case 'version':
    case '-v':
    case '--version': {
      const version = readVersion()
      return out(() => process.stdout.write(`tinkernote ${version}\n`), { version })
    }
    default:
      fail(`unknown command: ${command}\nRun "tinkernote help" for usage.`, 2)
  }
}

main().catch((err) => {
  if (err instanceof TinkerApiError) {
    return fail(`${err.message} (${err.status})`, 1, { kind: 'api', status: err.status })
  }
  if (err instanceof TinkerConfigError) return fail(err.message, 2, { kind: 'config' })
  fail(err instanceof Error ? err.message : String(err), 1, { kind: 'unknown' })
})
