# tinkernote

Headless, LLM-friendly command-line access to a single tinker-note vault.

`tinkernote` authenticates with an **Ed25519 API key** (generated in the web app) instead of
a browser session, so scripts and agents can read and write your notes over the REST API.
Every request is scoped to exactly the key owner's vault.

## How auth works

The server stores only your Ed25519 **public** key (in `.api-keys.json`, referenced by id
from `.users.json`). The **private** key lives only in your CLI env file. On each invocation
the CLI mints a short-lived (120-second) EdDSA JWT assertion signed with the private key and
sends it as `Authorization: Bearer <jwt>`. The server verifies the signature against the
stored public key and checks the key's expiry/revocation. Nothing secret is ever stored
server-side, and assertions can't be replayed beyond ~2 minutes.

### Encrypted (E2EE) vaults

If the vault you're connecting to has end-to-end encryption turned on, notes are stored on
the server as ciphertext ("envelopes") that the server itself cannot read. A key generated
*with the vault unlocked* additionally carries an X25519 private key, letting the CLI act as
a **device**: it decrypts every note it reads (`cat`, `search`, `sync`) and encrypts every
note it writes (`write`, `sync`), the same way the browser does. `cat`/`write` do this
transparently; `sync` decrypts remote content before comparing it against your local
plaintext files and encrypts local content before uploading, so a synced folder always holds
readable `.md` files on disk regardless of whether the vault is encrypted. An older key
(minted before this support existed, or minted while the vault was locked) has no device
wrap and fails with a clear error telling you to regenerate it from Settings → API Keys with
the vault unlocked. For a plaintext (non-encrypted) vault, none of this applies — content is
read and written as-is.

## Install

`tinkernote` is a standalone, dependency-free package published as `@msareen/tinker-note-cli`
(Node ≥ 18, or Bun). Install it globally to get the `tinkernote` command anywhere:

```bash
npm install -g @msareen/tinker-note-cli   # provides the `tinkernote` binary
tinkernote help
```

Or run it without installing — both `npx` (Node) and `bunx` (Bun) work identically:

```bash
npx @msareen/tinker-note-cli help
bunx @msareen/tinker-note-cli help
```

> Inside this repo you can also run the source directly with `bun run cli <command>` —
> it's the same program. All examples below use `tinkernote`; substitute `bun run cli`
> when working from the repo.

**Building from source** (needs a full checkout of the [tinker-note repo](https://github.com/msareen/tinker-note) — the build bundles the sibling `connected-lib/` folder):

```bash
cd cli
npm install
npm run build      # → dist/tinker-note-cli.js (the published bin)
```

## Setup

**Sign in through your browser** (the quickest way):

```bash
tinkernote auth                              # https://tinkernote.in
tinkernote auth --url http://localhost:3000  # any other server, e.g. a local dev one
```

`auth` (aliases `login`, `init`) generates the CLI's keys **on your machine**, opens
`<server>/cli-auth` in your browser and waits. On that page, check that the **verification
code** matches the one in your terminal, enter your Vault Password if the vault is
encrypted, and click Authorize. The CLI then writes `~/.tinker-cli/config.env` (mode `600`)
and checks the key with the server.

- No private key crosses the network. The page registers only the CLI's public signing
  key, and for an encrypted vault it wraps the Vault Key to the CLI's public X25519 key in
  the browser. What comes back to the CLI (key id, email) isn't secret.
- The verification code protects you from approving someone else's link: it's derived from
  the keys in the link, so a link that didn't come from your terminal shows a different code.
- **No browser on this machine** (SSH, a server): `--no-browser` prints the link to open
  anywhere you're signed in; the page then shows a `tnkc_…` completion code to paste back.
  Over SSH this mode is chosen automatically.
- The server needs a tinker-note version with the `/cli-auth` page. Against an older one,
  `auth` says so; use `tinkernote auth --paste` (below).

**Or paste a key** generated in the web app:

1. **Generate a key** in the web app: **Settings → Manage API Keys → Generate key**
   (pick a label and an expiry). The dialog shows a single `tnk_…` string **once** — copy
   it immediately; it is never shown again. That one string encodes everything the CLI
   needs: the server URL, your account email, the key id, and the Ed25519 signing key.

2. **Save it.** The quickest way is the interactive setup, which prompts for the key and
   writes it (mode `600`) for you — by default to `~/.tinker-cli/config.env`
   (`%USERPROFILE%\.tinker-cli\config.env` on Windows), so it's available from any
   directory:

   ```bash
   tinkernote auth --paste
   ```

   Re-running it shows the saved key masked (press Enter to keep it), and `--file <path>`
   writes to a different location instead of the default.

   Or do it by hand — one line in `~/.tinker-cli/config.env` (or copy
   `.tinker-cli.env.example` there and fill it in):

   ```env
   TINKER_TOKEN="tnk_..."
   ```

   **A config file is optional.** The CLI reads `process.env` first and only falls back to
   files, so `TINKER_TOKEN` can equally live in your shell environment (`export
   TINKER_TOKEN=...`) or in any file Bun auto-loads — `.env` / `.env.local` in the project
   root — when you run `bun run cli`. Lookup order is: `process.env` →
   `~/.tinker-cli/config.env` → a legacy `./.tinker-cli.env` in the current directory (kept
   as a fallback for setups from before the per-user default existed; still handy for
   scoping different creds to a specific project directory).

   <details>
   <summary>Legacy: the four discrete vars</summary>

   Before the packed token, credentials were four separate values. They still work, and are
   read whenever `TINKER_TOKEN` is unset:

   ```env
   TINKER_API_URL=http://localhost:3000
   TINKER_EMAIL=you@example.com
   TINKER_KEY_ID=00000000-0000-0000-0000-000000000000
   TINKER_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
   ```

   `TINKER_PRIVATE_KEY` accepts either inline PEM (quoted, one line, `\n`-escaped — a raw
   multi-line PEM won't parse) **or** a filesystem path to a `.pem` file, e.g.
   `TINKER_PRIVATE_KEY=./tinker-key.pem`.
   </details>

3. **Verify:**

   ```bash
   tinkernote whoami
   ```

Every request carries a 30-second timeout, so an unresponsive server fails with a clear
error instead of hanging a script forever. Library users can override it with `timeoutMs`
on the `Config`.

> `~/.tinker-cli/` lives outside any repo, so it's never at risk of being committed. The
> legacy `./.tinker-cli.env` and `*.pem` are gitignored for the same reason. Treat the
> API key like a password either way — it contains the signing key in full.

## Usage

```
tinkernote <command> [args] [--json]
```

| Command | Description |
| --- | --- |
| `auth` &nbsp;(aliases `login`, `init`) | Sign in through the browser and write `~/.tinker-cli/config.env`. `--url <server>` (default `https://tinkernote.in`), `--no-browser` (print the link, paste the completion code), `--paste` (paste a `tnk_…` key instead), `--file <path>` (another location) |
| `ls [path]` | List the vault tree (optionally filtered under `<path>`) |
| `tree [path]` | Same as `ls` |
| `cat <path>` &nbsp;(alias `read`) | Print a note's contents |
| `write <path> [opts]` | Create or update a note (see options below) |
| `rm <path>` | Delete a note (moves it to the recycle bin) |
| `mv <old> <new>` | Rename / move a note or folder |
| `reorder <path> <where>` | Change a note or folder's place in its folder's sidebar order: `--top`, `--bottom`, `--position <n>` (1-based), `--before <path>` or `--after <path>`. Prints the new order |
| `pin <path>` / `unpin <path>` | Pin or unpin a note or folder (kept at hand in the app's sidebar). Prints the pinned list; pinning something already pinned changes nothing |
| `pinned` | List pinned notes and folders, in pin order (folders end in `/`) |
| `mkdir <path>` | Create a folder |
| `rmdir <path>` | Delete an empty folder |
| `search <query>` | Full-text + filename search |
| `publish <path>` | Publish a note on your public blog and print its URL. The public copy is **not end-to-end encrypted**; asks first (`--yes` in scripts and with `--json`). `--title <t>` sets the post title (default: frontmatter `title`, then the file name). Publishing again replaces the public copy |
| `unpublish <path>` | Take a note off your blog (the note stays in the vault) |
| `published` | List published notes with their URLs |
| `share <path>` | Make a share link for a note (an unlisted public page, as the app's "Share link") and print it. The page is **not end-to-end encrypted**; asks first (`--yes` in scripts and with `--json`). A todo is shared as a readable page. Sharing again keeps the link and refreshes the page |
| `unshare <path>` | Revoke a note's share link: the URL stops working and its public copy is deleted |
| `shared` | List notes with a share link, and the links |
| `trash <sub>` &nbsp;(alias `recycle`) | The recycle bin: `ls` (default; newest first, with short ids), `show <ref>` (print a deleted note, decrypted), `restore <ref>` (put it back; a taken path gets a `(restored N)` name), `rm <ref>` and `empty` (gone for good; ask first, `--yes` in scripts). `<ref>` is the id, its first 8 characters, or the path the note was deleted from (its newest deletion; `rm` asks for the id when a path was deleted more than once) |
| `todo <sub>` | The Todo board's todos (notes in the vault's `Todos/` folder): `ls`, `add`, `edit`, `done`, `reopen`, `rm`, `reorder`, `archive`, `tags`. See [Todos](#todos) |
| `sync <local-dir> [remote-dir]` | Two-way sync with a local directory (`--dry-run` to preview, `--yes` to skip the prompt, `--prefer local\|server` to settle conflicts); also `-l`/`--local`, `-r`/`--remote` |
| `logout` | Revoke the saved API key on the server and remove it from `~/.tinker-cli/config.env` (the file is deleted if nothing else is in it). `--keep-key` only forgets it locally; `--file <path>` clears another file |
| `whoami` | Verify auth; prints the account plus the CLI and server versions |
| `install` / `uninstall` | Register (or remove) the local MCP server and the agent skill with coding agents — see [MCP server and one-step agent setup](#mcp-server-and-one-step-agent-setup) |
| `mcp` | Run the MCP server on stdio (agents start this themselves) |
| `skill install` / `skill print` | Install only the bundled agent skill, or print it — see [Installing only the `tinkernote` skill](#installing-only-the-tinkernote-skill) |
| `version` &nbsp;(aliases `-v`, `--version`) | Show the installed CLI version |
| `help` &nbsp;(aliases `-h`, `--help`) | Show usage |

**`write` content sources** (pick one):

- `--content "<text>"` — inline string
- `--from-file <file>` — read content from a local file
- piped **stdin** — `echo "..." | tinkernote write <path>`

By default `write` creates the note (`POST`); if it already exists it transparently falls
back to an update (`PUT`). Pass `--update` to force an update.

If the note is **published** on your blog, `write` also replaces its public copy with the new
text (as the web app does when you save), and prints `also updated its public copy → <url>`.
Likewise, if it has a **share link**, `write` (and every `todo` edit) refreshes the shared page and
prints `also updated its shared copy → <url>`. If a refresh fails, the note is still saved and a
warning goes to stderr. `rm` revokes a note's share link and `mv` takes it along (the server does both).

`write` refuses to write **empty** content read from stdin, because a closed stdin (cron,
systemd, CI, `< /dev/null`) is indistinguishable from an empty pipe and would silently
truncate the note. To blank a note deliberately, pass `--content ""`.

**`sync <local-dir> [remote-dir]`** — two-way sync between the vault and a local folder of
`.md` files.

A note that exists on only one side is copied to the other. For a note on both sides, the
question is *which side moved*, and the answer comes from `lastSyncAt` in `.sync-track` —
the moment the last sync finished. A sync stamps both copies with the same mtime, so
anything later than that has been touched since:

| local mtime | server mtime | result |
|---|---|---|
| ≤ `lastSyncAt` | ≤ `lastSyncAt` | unchanged |
| > `lastSyncAt` | ≤ `lastSyncAt` | **upload** — you edited it locally |
| ≤ `lastSyncAt` | > `lastSyncAt` | **download** — it was edited in the app |
| > `lastSyncAt` | > `lastSyncAt` | **conflict** — both sides moved |

Only that last row is ambiguous, and even then the timestamps aren't trusted on their own:
mtime moves without content moving (`cp -r`, `git checkout`, a restored backup, a no-op
save). So a suspected conflict is settled on the **bytes**. If they match, only the local
timestamp is corrected — nothing is written on either side. If they differ, it is a real
conflict and nothing is applied to it.

Sizes are compared first as a free filter (different sizes cannot be identical content),
so the remote file is fetched for comparison only when the sizes match.

Equal mtimes normally mean a previous sync stamped both sides, but mtime has one-second
granularity, so two edits landing in the same second also compare equal. When that happens
*and* both sides moved since the last sync, the content is checked rather than assumed —
silently hiding a divergence is the one outcome `sync` must never produce.

On the very first sync there is no `lastSyncAt`, so every note present on both sides is
treated as possibly-diverged and settled on content. `.sync-track` is rewritten after every
run; changing the scope with `-r` discards the baseline, since the files being compared are
no longer the ones the previous sync left behind.

`sync` **never deletes**, on either side. A note present on one side and absent on the
other is always treated as new and copied across. So a note deleted locally with `rm`
reappears on the next sync — deliberately: absence is ambiguous (deleted? never here? not
cloned yet?) and resolving it as "restore" costs one `rm`, while resolving it as "delete"
can empty a vault. Use `tinkernote rm <path>` to actually remove a note; it goes to the
recycle bin.

**Conflicts are never resolved automatically.** mtime is not evidence of an edit — it
moves for reasons unrelated to content, and it's compared across two machines whose clocks
need not agree. So the older edit is never silently overwritten; you're shown both sides
and asked:

```
2 file(s) changed on both sides — these are NOT synced automatically:

PATH              LOCAL SIZE       SERVER SIZE      LOCAL MODIFIED       SERVER MODIFIED
----------------  ---------------  ---------------  -------------------  -------------------
Work/standup.md   1.4 KB (1432 B)  1.6 KB (1640 B)  2026-08-27 09:14:02  2026-08-28 07:41:55
```

Each is then prompted individually — `[l]ocal`, `[s]erver`, or Enter to skip. Skipping is
the default: leaving both copies intact is always recoverable, overwriting one is not.

Pass `--prefer local` or `--prefer server` to settle every conflict the same way without
prompting. **This discards the losing version with no backup**, so it's for when you
already know which side is authoritative — not a way to silence the prompt.

Before touching anything, `sync` prints a table of every planned change (action, path,
each side's mtime) and asks for confirmation. Pass `--dry-run` to see the table and stop
there, or `--yes` to skip the prompt (required if stdin isn't a terminal — e.g. cron/CI).
`--yes` covers the unambiguous transfers **only**; conflicts are still left untouched.
`--json` also skips the prompt, since JSON output implies scripted/agent use, and reports
conflicts in a `conflicts` array (with `localSizeKb`, `serverSizeKb`, `localMtime`,
`serverMtime`) plus an `unresolvedConflicts` count, applying nothing to them unless
`--prefer` was given.

`[remote-dir]` scopes the sync to one vault subfolder instead of the whole vault — useful
when a local folder should mirror just one project. The first time you pass it, it's saved
to `<local-dir>/.sync-track` (a small JSON file, local-only — the server never sees it;
it also holds `lastSyncAt`), so
later runs of `tinkernote sync <local-dir>` remember the scope without repeating it.
Passing a `[remote-dir]` again always overwrites the tracked value.

If `.sync-track` is missing, the scope defaults to the whole vault. If it exists but can't
be read, `sync` **stops and asks you to restate the scope** rather than falling back to the
whole vault — silently widening the scope would pull the entire vault into a folder meant
to mirror one subfolder, and push that folder's files to the vault root. Passing
`-r <remote-dir>` (or `-r ""` for the whole vault) repairs the file.

A file that fails to transfer doesn't abort the run: the rest are still attempted, the
failures are listed on stderr, and `sync` exits `1`. The printed counts are what actually
transferred, not what was planned.

Both positionals also have explicit flag forms — `-l`/`--local <dir>` and `-r`/`--remote <dir>`
— if you'd rather not rely on argument order:

```bash
tinkernote sync -l ~/work-notes -r work
```

**Global flags:**

- `--json` — emit raw server JSON instead of human-readable output (use this for scripting
  and LLM tool calls).

**Exit codes:** `0` success · `1` HTTP/auth error (server error printed to stderr) ·
`2` usage/config error.

## Todos

The web app's Todo board shows notes kept in the vault's `Todos/` folder, one per todo, named
`t-<id>.md` (a random id, so no title shows in a file name, even in an encrypted vault). The
title, due date, priority, tags and so on are in the note's frontmatter (`type: todo`); the
body holds details, and `- [ ] step` lines in it are subtasks. The board's manual order is the
folder's sidebar order. `tinkernote todo` reads and changes the same notes:

```bash
tinkernote todo add "Pay rent fri 5pm #home !1 ~15m every month"
tinkernote todo                         # open todos, most urgent first; each line ends with its id
tinkernote todo ls --tag home --today   # tags filter (--all-tags to need every one), --overdue/--today/--week
tinkernote todo edit "pay rent" --due "sat 10am" --add-tag finance
tinkernote todo done 7f3k9q             # a repeating todo moves to its next date and stays open
tinkernote todo show "pay rent"         # details and numbered steps (subtasks)
tinkernote todo step "pay rent" --add "transfer from savings"
tinkernote todo step "pay rent" --check 2   # ticking the last open step completes the todo
tinkernote todo step "pay rent" --uncheck 2 # …and unticking one of a done todo reopens it (--rm <n> removes)
tinkernote todo reorder "pay rent" --top
tinkernote todo archive                 # move done todos to Todos/Archive/
tinkernote todo tags
```

`<todo>` is the id (`7f3k9q` or `t-7f3k9q`), the path, or the start of the title (case
ignored); a prefix that matches several todos is refused with the list of matches. Quick-add
text understands `#tag`, `!1`–`!3` (high to low), `~30m` (time it takes), `every day|week|month|3 days|weekdays`,
and dates like `today`, `tomorrow`, `yesterday`, `fri`, `next week`, `in 3 days`, `dec 20`,
`2026-12-20`, with an optional time (`5pm`, `17:30`, `noon`). In `edit`, `none` clears a field
(`--due none`). With `--json` every subcommand prints the same JSON as the matching MCP tool.

## Examples

```bash
# List everything
tinkernote ls

# Read a note as JSON (for an agent)
tinkernote cat notes/idea.md --json

# Create a note from a string
tinkernote write notes/idea.md --content "# Idea\n\nfirst thoughts..."

# Append-style write from a pipe
echo "# Daily log" | tinkernote write journal/2026-06-20.md

# Update an existing note from a file
tinkernote write notes/idea.md --from-file ./draft.md --update

# Move / rename
tinkernote mv notes/idea.md archive/idea.md

# Reorder inside a folder (the sidebar's manual order)
tinkernote reorder notes/idea.md --top
tinkernote reorder notes/idea.md --after notes/roadmap.md
tinkernote reorder notes/idea.md --position 3

# Publish to your blog (public, not encrypted), list, unpublish
tinkernote publish posts/hello.md            # asks first; prints the post URL
tinkernote publish posts/hello.md --yes --title "Hello, world"
tinkernote published
tinkernote unpublish posts/hello.md

# Search
tinkernote search "roadmap" --json

# Folders
tinkernote mkdir projects
tinkernote rmdir projects   # must be empty

# Two-way sync with a local mirror
tinkernote sync ~/notes --dry-run   # preview, no confirmation needed
tinkernote sync ~/notes             # shows the change table, then asks to confirm
tinkernote sync ~/notes --yes       # non-interactive (cron, scripts)
tinkernote sync ~/notes --prefer server   # settle every conflict toward the vault

# Scope a local folder to just one vault subfolder — remembered in .sync-track
tinkernote sync ~/work-notes work
tinkernote sync ~/work-notes        # scope remembered, no need to repeat "work"
```

## Using it from an LLM / agent

- Run `tinkernote help` to obtain the full command list at runtime, then drive the CLI with
  `--json` so responses parse cleanly.
- `whoami` is a cheap auth/health check before a batch of operations. It also
  reports the server's version — the CLI and the app are versioned separately,
  so this is where the two numbers meet. Servers predating `GET /api/version`
  report `server unknown`.
- All paths are relative to the vault root; the CLI cannot escape it (server-side path
  traversal guards apply), and a key only ever sees its owner's notes.

### MCP server and one-step agent setup

The package includes a local **MCP server**, `tinkernote mcp`, which gives agents typed tools
(`list_notes`, `read_note`, `write_note`, `delete_note`, `move_note`, `reorder_note`,
`pin_note`, `unpin_note`, `list_pinned`, `create_folder`, `remove_folder`, `search_notes`, `publish_note`, `unpublish_note`, `list_published`,
`share_note`, `unshare_note`, `list_shared`, `list_deleted`, `read_deleted`, `restore_deleted`, `purge_deleted`, `empty_recycle_bin`,
`list_todos`, `add_todo`, `update_todo`, `complete_todo`, `delete_todo`, `reorder_todo`,
`archive_todos`, `list_todo_tags`, `get_todo`, `edit_todo_step`, `whoami`) instead of shell commands. Every tool matches a command, with the same behaviour and output. It speaks MCP over
**stdio**: the agent launches it when needed and stops it afterwards, so there's nothing to
start by hand or keep running.

`reorder_note` changes a note's place in its folder's sidebar order. Ask for "top", "bottom",
a position ("make it 3rd") or "before/after <other note>". `list_notes` shows the current
order, and the tool replies with the new order as a numbered list.

`pin_note` / `unpin_note` pin or unpin a note or folder, as the app's sidebar Pin does, and reply
with the pinned list; `list_pinned` shows it. A pin follows its note through renames and moves.

The `*_todo*` tools are `tinkernote todo`: same arguments, refusals and output.

`publish_note` makes a note **public and unencrypted**; its description tells the agent to use it
only when you ask. Publishing and unpublishing are not available through remote MCP.

`share_note` / `unshare_note` / `list_shared` are `share` / `unshare` / `shared`: a share link is
public and unencrypted too, so the same rule applies, and making or revoking one is not available
through remote MCP (`list_shared` is, and `write_note` refreshes a shared page locally).

`list_deleted` / `read_deleted` / `restore_deleted` / `purge_deleted` / `empty_recycle_bin` are
`trash ls|show|restore|rm|empty`. The two permanent ones tell the agent to act only on your
explicit request, and are not available through remote MCP; listing, reading and restoring are.

It runs on your machine, so an end-to-end encrypted vault is decrypted **there**. The
tinker-note server only ever sees ciphertext and never receives your key.

```bash
npm install -g @msareen/tinker-note-cli
tinkernote auth                               # once: approve in the browser
tinkernote install                            # pick agents → registers MCP + installs the skill
```

`install` lists Claude Code, Claude Desktop, Codex, Cursor and Gemini CLI, pre-selects the ones
found on this machine (by their global config folder, or their CLI on `PATH`), and asks which to
set up. Enter accepts; type numbers (`1,3`), `all` or `none` to change the selection.

```bash
tinkernote install --agent claude-code,cursor   # no prompt, exactly these
tinkernote install --yes                        # no prompt, every agent found
tinkernote install --dry-run                    # show what would change
tinkernote install --force                      # replace an existing registration / skill
tinkernote install --no-skill                   # MCP only   (--no-mcp: skill only)
tinkernote uninstall                            # remove what install added
```

Your API key is **not** copied into any agent's config. `tinkernote mcp` reads it from
`~/.tinker-cli/config.env`, like every other command. Restart the agent after installing. For any
other stdio MCP client, register `{"command": "tinkernote", "args": ["mcp"]}`. Details:
[docs/mcp-server.md](https://github.com/msareen/tinker-note/blob/master/docs/mcp-server.md).

#### Remote MCP (server-managed or unencrypted vaults only)

If your vault is **server-managed** (you let the server unlock it) or not encrypted, an agent that
can't run the CLI locally can use the server's `/mcp` endpoint instead. Turn it on in
**Settings → Connect coding agents → Remote MCP**, create a remote MCP key there, then:

```bash
tinkernote install --remote https://your-server/mcp --token tnk_…   # writes url + key into the agent config
```

This is the one case where a key goes into an agent's config, so it must be a remote MCP key: it
can't open an end-to-end vault, and the CLI refuses any key that could. On the server, the admin
runs the endpoint with `tinkernote mcp service install` (pm2, systemd or launchd; `--port`,
`--app-url`) and sets `MCP_PORT` for the app so `/mcp` is forwarded to it, then rebuilds the app
(`bun run pm2:update`; the forwarding is fixed at build time). Only a remote MCP key works through
`/mcp`: the app refuses any other key sent there. Remote MCP is refused for
an end-to-end vault, and stops at once if you switch back to end-to-end or turn it off.

`whoami` also shows the vault mode: `none`, `end-to-end` (decrypted on this machine) or
`server-managed` (decrypted here when this key has its own wrap, otherwise unlocked by the server).

### Installing only the `tinkernote` skill

The package bundles a `SKILL.md` — a self-contained brief that teaches an agent this
command set (install, auth, the read/write/reorganize commands, `--json`) so it doesn't
have to rediscover it from `help` output each session. Install it into your agent's skill
directory with one command — `npx` and `bunx` both work, use whichever runtime you have:

```bash
npx @msareen/tinker-note-cli skill install                    # Claude Code, user-level (~/.claude/skills)
npx @msareen/tinker-note-cli skill install --agent codex       # Codex CLI (~/.codex/skills, or $CODEX_HOME)
npx @msareen/tinker-note-cli skill install --agent all         # both
npx @msareen/tinker-note-cli skill install --project           # this repo only (./.claude/skills), Claude Code
npx @msareen/tinker-note-cli skill install --force              # overwrite an existing install

bunx @msareen/tinker-note-cli skill install                    # same, via Bun
```

Start a new agent session afterward to pick it up. For any other agent that reads a
`SKILL.md`-shaped file from its own directory, `tinkernote skill print` writes the raw
content to stdout so you can redirect it yourself:

```bash
npx @msareen/tinker-note-cli skill print > /path/to/that/agent/skills/tinkernote/SKILL.md
bunx @msareen/tinker-note-cli skill print > /path/to/that/agent/skills/tinkernote/SKILL.md
```

## Errors you may meet on an encrypted vault

- **"This vault is end-to-end encrypted and this client sent plaintext"** (`409 vault-encrypted`): the server rejects plaintext notes once a vault is fully encrypted. Use an API key created *after* encryption was enabled (it carries vault access) and CLI 0.6.0 or newer.
- **"The server holds no vault for this account"** (`409 no-vault`): an encrypted note was sent but encryption has been disabled.
- **"Encryption enrollment is not finished"** (`409 enrollment-incomplete`): finish "Encrypt existing notes" in the app first.
- **`mv` onto an existing note** fails with `409 File already exists`; it no longer replaces the destination. Remove or rename the target first.
- **There is no auth-bypass mode on the server any more.** Every request needs a valid, approved API key, including against a local dev server.

## Revoking access

To sign this machine out, run:

```bash
tinkernote logout            # revoke the key on the server, then delete it locally
tinkernote logout --keep-key # only delete it locally (the key is also used elsewhere)
```

If the server can't be reached, `logout` removes nothing, so you can retry. `TINKER_TOKEN`
set in your environment isn't something the CLI can unset; `logout` warns if it is.

You can also revoke any key from **Settings → Manage API Keys**. Revocation (and account
de-approval) takes effect on the very next request — no need to wait for the key's expiry.

## Programmatic usage

The same request/auth/sync logic that powers the CLI is also importable directly, under a
separate subpath so it doesn't pull in argument parsing or interactive prompts:

```ts
import { createClient, loadConfigFromEnv } from '@msareen/tinker-note-cli/api'

const client = createClient(loadConfigFromEnv()) // reads TINKER_TOKEN / ~/.tinker-cli/config.env
// or: createClient({ apiUrl, email, keyId, privateKey }) with explicit values

const { tree } = await client.listTree()
const note = await client.read('notes/idea.md')
await client.write('notes/idea.md', '# updated content')
await client.remove('notes/idea.md')
```

Errors are thrown, never printed/`process.exit`ed: `TinkerApiError` (has `status`/`body`) for
HTTP failures, `TinkerConfigError` for missing/invalid config. The vault sync algorithm is
exposed the same way — `planSync(client, { localDir, remoteDir? })` computes what would
change, `applySync(client, plan.actions)` performs it — with no TTY prompts or table
rendering baked in, so a caller can drive it non-interactively.

See [`api-doc.md`](./api-doc.md) for the full exported surface (`TreeNode`, `FileTreeResult`,
`SearchResult`, `SyncAction`, `SyncPlan`, etc.) with signatures and usage examples, generated
from the JSDoc comments in `connected-lib/src/api.ts` (re-exported as `tinker-api.ts`) and `tinker-note-cli.ts` via `npm run docs`.

In the source repo, the API client, token decoding and vault-decryption code live in a shared source folder, `connected-lib/`, which also backs this package's local MCP server (`tinkernote mcp`). It is bundled into this package at build time, so the published package has no runtime dependencies.
