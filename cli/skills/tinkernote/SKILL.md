---
name: tinkernote
description: >
  Read, write, and reorganize notes in a tinker-note vault headlessly, from any
  coding agent. Use this skill whenever the user asks to create, edit, move,
  rename, delete, search, or restructure notes/files in their tinker-note vault,
  or mentions "tinker-note", "my notes vault", "tinkernote", "tinker-cli", or a
  note path that isn't a file in the current repo. Covers install (npx, bunx, or
  global), one-time auth setup, and the full command set (ls/tree, cat, write,
  mv, rm, mkdir, rmdir, search, sync) including the --json flag for
  machine-parseable output.
metadata:
  author: tinker-note
---

# tinkernote

`tinkernote` is a dependency-free, headless CLI for a **tinker-note** vault — a
folder of `.md` files served by the tinker-note web app. It talks to the vault
over the same REST API the web app uses, authenticating with a per-user
Ed25519 API key instead of a browser session. Use it instead of guessing file
paths or asking the user to click around the UI: it is the fastest, most
reliable way for an agent to read, write, or rearrange notes in someone's vault.

## When to use this

- The user's request is about content in their notes vault, not the current
  git repo (e.g. "add a task to my grocery list note", "move my meeting notes
  into a Work folder", "find every note that mentions Q3").
- You need to enumerate what notes exist before deciding what to change.
- You need machine-parseable output to drive further automation — pass
  `--json` to any command.

## Install

Prefer running via `npx` (Node) or `bunx` (Bun) — no global state, always the
latest version, and both behave identically:

```bash
npx @msareen/tinker-note-cli <command> [args] [--json]
bunx @msareen/tinker-note-cli <command> [args] [--json]
```

If it will be invoked repeatedly in a session, installing globally avoids the
npx/bunx cold-start on every call:

```bash
npm install -g @msareen/tinker-note-cli    # or: bun add -g @msareen/tinker-note-cli
tinkernote <command> [args] [--json]
```

The rest of this doc uses `tinkernote` — substitute `npx @msareen/tinker-note-cli` or
`bunx @msareen/tinker-note-cli` if not installed globally.

## One-time setup (auth)

### How it works

Auth is asymmetric, not a browser session: the web app generates an
**Ed25519 keypair** and stores only the **public** key server-side. The
**private** key lives only in the CLI's local env file (packed inside the
`tnk_…` API key the user is given). On every invocation
the CLI mints a short-lived (120-second) signed JWT assertion from the
private key and sends it as a bearer token; the server checks it against the
stored public key. Nothing secret ever leaves the machine the private key is
on, and each assertion is single-use for ~2 minutes, so there's nothing
long-lived to leak.

Every invocation needs one value — `TINKER_TOKEN`, the `tnk_…` API key,
which packs the server URL, account email, key id and private key into a
single string. It's sourced from env vars, then `~/.tinker-cli/config.env`
(`%USERPROFILE%\.tinker-cli\config.env` on Windows) by default, then a legacy
`./.tinker-cli.env` in the current directory. (Older setups may instead use
four discrete vars — `TINKER_API_URL`, `TINKER_EMAIL`, `TINKER_KEY_ID`,
`TINKER_PRIVATE_KEY` — which still work when `TINKER_TOKEN` is unset.)

### Steps

1. Check first whether they're already configured:

   ```bash
   tinkernote whoami
   ```

   Success prints the account email; failure prints exactly which vars are
   missing plus these same next steps.

2. If it fails, a new key has to be generated — there's no way to recover an
   existing one after the fact. In the web app: **Settings → Manage API Keys →
   Generate key** (pick a label and an expiry). The dialog shows the `tnk_…`
   key **once**.

3. Have the user run the interactive prompt themselves in their own terminal
   (it keeps an existing key on Enter, and writes the file at mode `600`):

   ```bash
   tinkernote auth   # aliases: login, init — prompts for the API key
   ```

Do not ask the user to paste the API key into chat if you can avoid it — it
contains the signing key in full, so it is a password. Prefer they run
`tinkernote auth` themselves. If they do paste it, write it straight to
`~/.tinker-cli/config.env` as `TINKER_TOKEN="tnk_..."` and don't echo it
back.
Revoking a key (Settings → Manage API Keys) takes effect on the very next
request, no expiry wait needed — useful if a key was ever exposed.

## Core commands

Always pass `--json` when you intend to parse the output yourself; omit it
when the output is just for the user to read.

| Command | What it does |
|---|---|
| `whoami` | Verifies auth and prints the configured account. Cheap health check before a batch of operations. |
| `tree` | Lists the *entire* vault structure, nested. Run this first to orient before any multi-step task. |
| `ls [folder]` | Lists one folder (or the vault root if omitted) — narrower than `tree`. |
| `cat <path>` (alias `read`) | Prints a note's raw markdown content to stdout. |
| `write <path>` | Creates the note if it doesn't exist, updates it if it does. Content from `--content "<text>"`, `--from-file <file>`, or piped stdin. `--update` forces a PUT and fails if the note doesn't already exist (use when you specifically mean "edit", not "create-or-edit"). |
| `mv <old> <new>` | Renames or moves a note *or folder*. A folder move takes its contents with it in one call — use this for reorganizing, never delete-and-recreate. |
| `mkdir <folder>` | Creates a folder. Usually unnecessary — `write`ing a note under a new path creates its parent folders implicitly. |
| `rmdir <folder>` | Deletes a folder — only succeeds if it's empty. |
| `rm <path>` | Deletes a note. Not permanent: it moves to the recycle bin server-side, so it's recoverable by the user from the web app. |
| `search "<query>"` | Full-text + filename search across the whole vault; returns matching paths and the matching lines. |
| `sync <local-dir> [remote-dir]` | Two-way, mtime-based sync between a local folder and the vault (or a subfolder of it) — see below. |

```bash
tinkernote tree --json
tinkernote write notes/idea.md --content "# Idea\n\nthoughts..."
cat local.md | tinkernote write journal/today.md
tinkernote mv Inbox/draft.md Projects/Q3/draft.md
```

Paths are vault-relative (e.g. `Personal/Guest List.md`), not filesystem
paths.

## Reorganizing a vault (multi-step tasks)

1. `tinkernote tree --json` to see the current structure.
2. Plan moves/renames as a list of `mv <old> <new>` calls — folders move all
   their contents in one call, no need to move files individually.
3. Run the `mv`/`mkdir`/`rmdir` calls. Since `rm`/`mv` are effectively
   irreversible from the CLI's perspective (recycle bin aside), narrate the
   plan to the user before executing anything destructive across many files.

## Syncing a local directory

For bulk import/export or keeping a local folder mirrored with the vault (or
a subfolder of it), use `sync` instead of scripting `write`/`cat` in a loop —
it's two-way and mtime-based (newest file wins per path):

```bash
tinkernote sync <local-dir> [remote-subfolder] --dry-run   # preview first
tinkernote sync <local-dir> [remote-subfolder] --yes       # apply, no prompt
```

## Reference

Full command reference: `tinkernote help`. Full prose docs (auth internals,
programmatic `@msareen/tinker-note-cli/api` import, troubleshooting): the
package's `README.md` and `api-doc.md`.
