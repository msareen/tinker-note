---
name: tinkernote
description: >
  Read, write, and reorganize notes in a tinker-note vault headlessly, from any
  coding agent. Use this skill whenever the user asks to create, edit, move,
  rename, delete, search, or restructure notes/files in their tinker-note vault,
  or mentions "tinker-note", "my notes vault", "tinkernote", "tinker-cli", or a
  note path that isn't a file in the current repo. Covers install (npx, bunx, or
  global), one-time auth setup, and the full command set (ls/tree, cat, write,
  mv, rm, mkdir, rmdir, search, sync, todo) including the --json flag for
  machine-parseable output. Always sync before editing a note that also lives
  in a local directory.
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

### MCP tools, if registered

If this agent has `tinkernote` MCP tools available (`list_notes`, `read_note`,
`write_note`, `search_notes`, …), prefer them to shelling out: they take the
same vault-relative paths and need no `--json` parsing. The user registers them with
`tinkernote install`. Both routes use the same API key and handle encrypted vaults
locally. If a tool says no API key is configured, ask the user to run
`tinkernote auth`. There is no `sync` tool, so use the `sync` command for that.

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

2. If it fails, have the user sign in themselves, in their own terminal. It
   opens their browser; they check the verification code matches, enter
   their Vault Password if the vault is encrypted, and approve:

   ```bash
   tinkernote auth                              # https://tinkernote.in
   tinkernote auth --url http://localhost:3000  # another server
   ```

   `--no-browser` prints the link instead (for SSH or headless machines) and
   asks for the completion code the page shows. `--paste` accepts a `tnk_…`
   key made in the web app (Settings → Manage API Keys → Generate key)
   instead.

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
| `whoami` | Verifies auth and prints the configured account, the CLI and server versions, and the vault mode (`none`, `end-to-end`, `server-managed`). Cheap health check before a batch of operations. |
| `tree` | Lists the *entire* vault structure, nested. Run this first to orient before any multi-step task. |
| `ls [folder]` | Lists one folder (or the vault root if omitted) — narrower than `tree`. |
| `cat <path>` (alias `read`) | Prints a note's raw markdown content to stdout. |
| `write <path>` | Creates the note if it doesn't exist, updates it if it does. Content from `--content "<text>"`, `--from-file <file>`, or piped stdin. `--update` forces a PUT and fails if the note doesn't already exist (use when you specifically mean "edit", not "create-or-edit"). |
| `mv <old> <new>` | Renames or moves a note *or folder*. A folder move takes its contents with it in one call — use this for reorganizing, never delete-and-recreate. |
| `reorder <path> --top\|--bottom\|--position <n>\|--before <path>\|--after <path>` | Changes a note's or folder's place in its folder's sidebar (manual) order and prints the new order as a numbered list. Only within one folder: to change folders, `mv` first. `ls <folder>` shows the current order. |
| `pin <path>` / `unpin <path>` / `pinned` | Pins or unpins a note or folder (the app's sidebar Pin, which keeps it at hand) and prints the pinned list; `pinned` lists them. A pin follows its note through `mv`. |
| `publish <path> [--title <t>] --yes` | Publishes a note on the user's **public** blog and prints its URL. The public copy is **not encrypted**, even in an encrypted vault. **Only when the user explicitly asks** to publish that note; always pass `--yes` (there is no terminal to confirm in). Publishing again replaces the public copy. |
| `unpublish <path>` | Takes a note off the blog; the note stays in the vault. |
| `published` | Lists published notes with their URLs. Check it before editing: `write` to a published note also updates its public page. |
| `share <path> --yes` | Makes a share link (an unlisted **public**, unencrypted page, the app's "Share link") and prints it. **Only when the user explicitly asks** to share that note; always pass `--yes`. Sharing again keeps the link. `write` and `todo` edits keep a shared page up to date; `rm` revokes the link, `mv` keeps it. |
| `unshare <path>` / `shared` | Revokes a note's share link / lists notes with a link. |
| `trash [ls\|show\|restore\|rm\|empty] [<ref>]` | The recycle bin (where `rm` sends notes). `ls` lists it with short ids; `show <ref>` prints a deleted note; `restore <ref>` puts it back (a taken path gets a `(restored N)` name). `<ref>` is the id, its first 8 characters, or the path it was deleted from. `rm <ref> --yes` and `empty --yes` delete **for good**: only when the user explicitly asks. |
| `mkdir <folder>` | Creates a folder. Usually unnecessary — `write`ing a note under a new path creates its parent folders implicitly. |
| `rmdir <folder>` | Deletes a folder — only succeeds if it's empty. |
| `rm <path>` | Deletes a note. Not permanent: it moves to the recycle bin, so `trash restore <path>` (or the web app) brings it back. |
| `search "<query>"` | Full-text + filename search across the whole vault; returns matching paths and the matching lines. |
| `sync <local-dir> [remote-dir]` | Two-way sync between a local folder and the vault (or a subfolder of it). Never deletes; never silently overwrites a note that changed on both sides — see below. |
| `todo [ls\|add\|edit\|show\|step\|done\|reopen\|rm\|reorder\|archive\|tags]` | The user's todos (the app's Todo board). Use this, not `write`, for anything about todos, tasks or reminders-to-do: see "Todos" below. |

```bash
tinkernote tree --json
tinkernote write notes/idea.md --content "# Idea\n\nthoughts..."
cat local.md | tinkernote write journal/today.md
tinkernote mv Inbox/draft.md Projects/Q3/draft.md
tinkernote reorder Projects/Q3/draft.md --top
tinkernote pin Projects/Q3/draft.md
tinkernote trash restore Inbox/old.md
```

Paths are vault-relative (e.g. `Personal/Guest List.md`), not filesystem
paths.

## Todos

Todos are notes in the vault's `Todos/` folder (`t-<id>.md`, `type: todo` frontmatter), shown
by the app's Todo board. Change them with `tinkernote todo` (or the `*_todo*` MCP tools), never
by writing those files with `write`: the commands keep the format, the order and repeating
dates right.

```bash
tinkernote todo --json                              # open todos, most urgent first
tinkernote todo ls --tag work --week --json         # filters: --tag (repeat; --all-tags), --untagged, --overdue/--today/--week, --done/--all
tinkernote todo add "Send invoice fri 5pm #work !1 ~30m"   # quick add: #tag, !1-!3, ~time, dates, "every week"
tinkernote todo add "Book flights" --due 2026-12-20 --tag travel --note "- [ ] compare prices"
tinkernote todo edit "send invoice" --due none --add-tag finance   # "none" clears a field
tinkernote todo done <todo>                         # repeating ones move to the next date
tinkernote todo show <todo> --json                  # details + steps numbered from 1
tinkernote todo step <todo> --add "call the bank"   # also --check <n>, --uncheck <n>, --rm <n>
                                                    # ticking the last open step completes the todo
tinkernote todo reorder <todo> --top                # the board's manual order
tinkernote todo archive                             # done todos → Todos/Archive/
```

`<todo>` is the id printed at the end of each `ls` line, or the start of the title; if a
title prefix matches several todos the command fails and lists them — use the id. Use `rm`
only when the user asks to delete a todo; finishing one is `done`.

## Reorganizing a vault (multi-step tasks)

1. `tinkernote tree --json` to see the current structure.
2. Plan moves/renames as a list of `mv <old> <new>` calls — folders move all
   their contents in one call, no need to move files individually.
3. Run the `mv`/`mkdir`/`rmdir` calls. Since `rm`/`mv` are effectively
   irreversible from the CLI's perspective (recycle bin aside), narrate the
   plan to the user before executing anything destructive across many files.

## Sync before you edit

**If the notes you are about to change also live in a local directory, run
`sync` first — before reading, and before writing.** The vault is edited from
the web app and from other machines, so whatever you last saw may be stale.
Editing on top of a stale copy is how an edit made elsewhere gets silently
reverted.

```bash
tinkernote sync <local-dir> [remote-subfolder] --json   # reconcile, then work
```

Do the same at the end, after your edits, to push them back.

This does not apply when you are working purely through `cat`/`write` against
the vault and there is no local mirror — those always hit the server directly
and are never stale.

## Syncing a local directory

For bulk import/export or keeping a local folder mirrored with the vault (or
a subfolder of it), use `sync` instead of scripting `write`/`cat` in a loop.

```bash
tinkernote sync <local-dir> [remote-subfolder] --dry-run   # preview first
tinkernote sync <local-dir> [remote-subfolder] --yes       # apply, no prompt
```

Two guarantees worth relying on:

- **`sync` never deletes anything, on either side.** A note missing from one
  side is treated as new on the other and copied across, not removed. So a
  note the user deleted locally with `rm` will come back on the next sync —
  that is deliberate, not a bug. To actually remove a note, use
  `tinkernote rm <path>`, which puts it in the recycle bin.
- **A note that changed on both sides is never resolved automatically.** It is
  reported as a *conflict* and left alone. `--yes` does not override this; it
  only approves the unambiguous transfers. A note only *you* changed, or only
  the vault changed, still transfers automatically — `sync` tracks when it last
  ran, so a one-sided edit is not mistaken for a conflict.

### Handling conflicts

A conflict means the same note has different content locally and in the vault.
`sync --json` reports them in a `conflicts` array and applies nothing to them:

```json
{
  "downloaded": 2, "uploaded": 1, "touched": 0, "unresolvedConflicts": 1,
  "conflicts": [
    { "path": "Work/standup.md",
      "localSizeKb": 1.4, "serverSizeKb": 1.6,
      "localSizeBytes": 1432, "serverSizeBytes": 1640,
      "localMtime": 1756300000, "serverMtime": 1756310000 }
  ]
}
```

Do not pick a winner from the sizes or timestamps — they are shown for the
user's benefit and are not evidence of which version is better. Read both
versions and decide on the content:

1. `tinkernote cat <path>` — the vault's copy.
2. Read the local file at `<local-dir>/<path>`.
3. Compare them. Usually the right answer is a **merge**: combine both sets of
   changes, `tinkernote write <path>` the merged result, then copy the same
   merged text over the local file so the two agree and the conflict is gone.
4. Only when one version is genuinely a superset or the other is obviously
   stale should you discard a side. To do that in bulk non-interactively:

   ```bash
   tinkernote sync <local-dir> --prefer server   # vault wins, local overwritten
   tinkernote sync <local-dir> --prefer local    # local wins, vault overwritten
   ```

   `--prefer` **discards the losing version with no backup.** Never reach for
   it to make a conflict go away — only after you have read both sides, or the
   user has told you which one to keep.

If you cannot confidently merge, leave the conflict and tell the user what
differs. An unresolved conflict costs nothing; a wrong resolution destroys
work that exists nowhere else.

## Reference

Full command reference: `tinkernote help`. Full prose docs (auth internals,
programmatic `@msareen/tinker-note-cli/api` import, troubleshooting): the
package's `README.md` and `api-doc.md`.
