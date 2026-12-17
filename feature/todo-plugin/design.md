# Todo plugin: post-it board, CLI and MCP

A Todo board inside tinker-note: a ribbon button (a bottom-bar tab on a phone) that opens a board of equal-size, post-it style cards, each showing when it's due as a countdown, sortable by how close the due date is, filterable by tags. Todos are still notes (markdown files, encrypted with the vault like any note) but a special kind: they live in their own folder, keep their own order, and are fully usable from the `tinkernote` CLI and the MCP server (the repo's CLI/MCP parity rule).

## Decisions (2026-12-16)

| Question | Decision |
|---|---|
| Storage | Notes in a fixed vault folder **`Todos/`**, each with `type: todo` frontmatter. The folder is **hidden from the file explorer** while the plugin is on (setting: "Show the Todos folder in the file explorer", kept with `ctx.storage`). CLI `ls`/`cat`/`sync` still see the files. |
| File names | **`Todos/t-<6 random base32>.md`**, never derived from the title: file names and `.app-state.json` are plaintext on the server even in an encrypted vault, so a title-based name would leak the todo. The name never changes, so the order and open tabs don't churn. |
| Order | The folder's sidebar order: `.app-state.json` `ordering["Todos"]`, written with `PUT /api/order`. One source of truth for the app, CLI and MCP; new todos go first (`placeAtTop`). Accepted limits: the order doesn't travel with CLI `sync`/git, and two devices reordering at the same moment can overwrite each other (as in the sidebar). |
| Mobile | A **bottom nav bar** on the phone's home screen (Notes · Todos, from ribbon items marked `mobile`). Todos fills the screen as a one-column list with a + button; swipe right completes, swipe left snoozes to tomorrow. |
| v1 extras | Priority and an Urgency sort, quick-add syntax, repeating todos, subtasks and a time estimate. |
| Done items | Stay as `status: done`, hidden under a collapsible **Done** section, with a 6 s undo. **Clear completed** moves them to `Todos/Archive/`. |

## Note format (shared by app, CLI and MCP)

```markdown
---
type: todo
title: Pay rent
status: open            # open | done
due: 2026-12-20T17:00   # local wall-clock time, no zone; or a date only: 2026-12-20
priority: 1             # 1 high, 2 medium, 3 low; absent = none
tags: [home, finance]
repeat: monthly         # daily | weekdays | weekly | monthly | yearly | every N days|weeks|months
estimate: 30m           # 15m, 1h, 1h30m
color: yellow           # optional post-it colour (otherwise the colour follows urgency)
snoozed: 2026-12-18     # optional: hidden from the board until this date
created: 2026-12-16T10:04:00Z
completed: 2026-12-20T16:58:00Z
---
Free-form details. Checklist lines are subtasks:
- [x] Transfer from savings
- [ ] Pay
```

Rewrites change only the keys they own: unknown keys, comments, CRLF and the body are kept byte for byte, and a new key goes after the last key that sorts before it. A note in `Todos/` without `type: todo` is ignored by the board and left alone. A due time is local wall-clock time, which is what "fri 5pm" means on every device.

## Pieces

- **`connected-lib/src/todo.ts`** (pure, no imports): the frontmatter editor, normalizers, `parseTodo`/`serializeTodo`/`updateTodoContent`, `urgencyBucket` (overdue · today · tomorrow · this week · later · no date), `dueLabel` ("in 3h", "2h overdue", "Yesterday", "Fri"), `nextOccurrence` (strictly after today; Jan 31 monthly → Feb 28; weekdays skip weekends), `completionPatch` (a repeating todo moves to its next date and stays open), `sortTodos` (manual · urgency · due · created · priority; urgency = bucket, then priority, then due, then manual order), `filterTodos` (tags any/all, untagged, text, overdue/today/week, snoozed), `parseQuickAdd`, `editPatch`, `queryTodos`, `splitChecklist`/`joinChecklist`/`setTodoBody` (the body as details plus a checklist, written back with the frontmatter byte for byte), the text formatters. Tests: `connected-lib/todo.test.ts`.
- **`connected-lib/src/todoVault.ts`**: the same operations on a `VaultSession` (so encryption and remote-MCP rules apply): `listTodos`, `findTodo` (id, `t-id`, name, path, exact title, unique case-insensitive title prefix; ambiguous → the list of matches), `addTodo`, `updateTodo`, `completeTodo`, `reopenTodo`, `deleteTodo`, `reorderTodo` (reuses `reorderInFolder`), `archiveDone`, `todoTags`.
- **CLI** `tinkernote todo [ls|add|edit|done|reopen|rm|reorder|archive|tags]` (`cli/todo.ts`); **MCP** `list_todos`, `add_todo`, `update_todo`, `complete_todo`, `delete_todo`, `reorder_todo`, `archive_todos`, `list_todo_tags` (`cli/mcp/todoTools.ts`). Same arguments, refusals and output; `--json` prints the MCP tool's JSON. Remote MCP needs no allowlist change (files, folders, order PUT). Tests: `cli/todo.test.ts` (a fake server driving both the CLI and the stdio MCP server).
- **Plugin contract** (`lib/plugins/`): `ctx.notes` (`notes:read`/`notes:write`), `ViewSpec.location: 'page'`, `ctx.explorer.hide`, `RibbonItemSpec.mobile`/`shortTitle`, `lib/vaultEvents.ts`. See `feature/plugins/design.md`.
- **The plugin** (`components/plugins/todo/`): `todoPlugin.tsx` (manifest `todo`, default on, permissions `notes:read`, `notes:write`, `storage`; ribbon item, page view `board`, commands `todo.open`, `todo.new` (Ctrl+Alt+T), `todo.clear-completed`; the explorer setting; an "Open in Todos" file action), `todoModel.ts` (a plugin-local zustand store: load with 6 reads at a time, optimistic writes with rollback, one write at a time per todo, undo), `TodoBoard.tsx`, `TodoCard.tsx` (the card at rest, 308px tall on desktop and 252px on a phone, title up to 5 / 4 lines; and the card with focus: edited in place), `TodoOptions.tsx` (the options row and its panels, inside the open card), `todoView.ts` (per-device sort/filter in localStorage `todo-view`). It imports only the plugin contract, `connected-lib/src/todo.ts`, React, lucide and dnd-kit (`lib/plugins/boundary.test.ts`).
- **Editing in place** (2026-12-17, replacing the side drawer): clicking a card (or Enter) gives it focus. On desktop it lifts over the cards below it (absolutely placed in its slot, so the grid doesn't move); on a phone it grows in place. The title is a text field, the body is "Add details" plus a checklist (tick, edit, Enter for a new step, Backspace on an empty one to remove it, "Add a step"), and under them a row of options (Due date, Priority, Tags, Repeat, Time it takes, Colour, Snooze, Open as note, Delete), each showing its value and opening one panel inside the card. Every change saves as it is made (`todoModel.setBody` for the body). Escape, a press outside the card, or Tab past its end puts it down (the field being typed in saves first); losing window focus doesn't. A body whose steps sit between paragraphs is edited as one markdown field rather than reordered. dnd-kit's `aria-disabled` is not passed to the card (it would disable every field inside an open or done card).
- **Due-soon badge** (2026-12-17): the Todos ribbon icon (and its phone bar entry) shows how many open, unsnoozed todos are late or due within a day (a timed one due in under 24 hours, a date-only one due today; `dueSoon`), red when any is late. The plugin loads the todos at start-up for it, follows note changes and re-counts every minute (time passing is enough to make one due soon). New contract: `RibbonItemSpec.badge`, `RibbonItemHandle.setBadge`.
- **Steps finish the todo** (2026-12-17): ticking the last open step completes the todo (undo offered); a repeating one moves to its next date with its steps unticked for the next round; unticking a step of a done todo reopens it. One rule, `applyStepChange`, for the board (resting card and open card), `tinkernote todo step` and the MCP `edit_todo_step`; `todo show` / `get_todo` list the numbered steps. Cards list done steps after the open ones, below a divider, struck through and dimmed (display only; the note keeps its order).
- **Share link** (2026-12-17): the open card's "Share link" option makes a public link (permission `notes:share`, new; `ctx.notes.share` posts to `/api/share` like the note menu). It warns that the copy is not end-to-end encrypted, then shows the link with Copy and Stop sharing; a shared card carries a link mark. The public page is `todoShareMarkdown` (title, a line of what is set, details and steps; the colour, snooze date and other frontmatter stay private), and `lib/shareContent.ts` is used by every share path (the card, the note menu, and the re-share after an editor save or a board write), so the page never turns into raw frontmatter. Not in the CLI or MCP (neither shares notes). Archiving or moving a shared todo leaves the link on its old path, as for any note.
- **Checklist at rest** (2026-12-17): a resting card shows the body's text (three lines) and every step with its tick box, fading out where the card ends (`bodyOverview`). Ticking a step there doesn't open the card; it changes only that one character of the note (`toggleTodoSubtask`, `model.toggleStep`), so a body that mixes steps and text, which the open card edits as markdown, can still be ticked from the board.
- **Keys** (2026-12-17): Enter moves on to the next row (title → details → first step or "Add a step"; in a step it adds the next step), Shift+Enter starts a new line in the details. The markdown box for a mixed body keeps Enter as a new line.
- **Sizes** (2026-12-17): a card at rest is 308px tall on desktop and 252px on a phone (up 75%), the title up to four lines (three on a phone); the open card never gets shorter than that, and its options row sits at its bottom.
- **Open as note**: the note header shows a todo's frontmatter `title` ("Todo · Todos" under it) instead of its random file name, and clicking it doesn't rename (`components/layout/Breadcrumb.tsx`).
- **Mobile**: `AppShellMobile` starts plugins, draws `MobileNavBar` when two or more items ask for it, shows a page view in the home overlay instead of the tree, and Back closes a sheet in the page, then the page; a note opened from the board returns to it on Back.

## Status

**v1 built (2026-12-16); editing in place 2026-12-17.** Everything above. Checks:

- `bun test`: `connected-lib/todo.test.ts`, `cli/todo.test.ts`, `cli/mcp/server.test.ts` (tool list), `lib/plugins/notes.test.ts` (`ctx.notes` against `MemoryBackend`, plaintext and encrypted, permissions, dirty-tab refusal, the read cache, registry page views / `explorer.hide` / mobile items), `components/plugins/todo/todoModel.test.ts` (add, complete + undo, repeat, reorder, archive, rollback, two quick edits, a damaged note, `setBody`), `lib/plugins/boundary.test.ts`.
- Browser: `e2ee-tests/web-todo.mjs` against a throwaway dev server on a password account's encrypted vault (92 checks: quick add and its preview, equal card sizes, countdowns, urgency groups, envelopes on disk with random names and no title in `.app-state.json`, the explorer setting, tag filters any/all, complete + undo, a repeat moving on, editing a card in place (title, details, steps, priority, tags; neighbours keep their place; Escape and a click outside put it down, the click also dropping the focus; the open card is two columns wide and pushes its neighbours aside, covering none, and they slide back when it is put down; the edits are kept), Open as note titled with the todo's title and showing its steps, drag order surviving a reload and unlock, sorts that refuse a drag, a share link (the warning, the link, the readable copy on disk and the public page, a board edit reaching it, the link mark, Stop sharing → 404, deleting a shared todo → 404), card heights, the options at the bottom of the open card, Clear completed, Todos and the explorer as one switch on desktop, and at 390 px the section bar above the +/camera/mic bar, the one-column list, the + sheet, swipe to complete, the open card filling the card area (not the screen) with a gap, a Back button and the area dimmed, Back putting it down, Open as note and Back to the board (as the installed app, since the Back guard only runs in standalone mode)). Scenarios: `e2ee-tests/gherkins/17-todo-plugin.feature`. `web-ribbon.mjs` (now switches the todo plugin off, since it tests its own icons), `web-marketplace.mjs` and `web-plugin-storage.mjs` still pass.

Deviations from the plan:

- `ctx.notes` caches reads in memory per plugin, keyed on the listing's `mtime:size`, instead of going through `noteCache`; there is no `search` and no offline queue (calls fail with `offline`).
- Quick add does not understand numeric short dates like `12-20` (ambiguous between day-month and month-day); `dec 20`, `20 dec` and ISO dates work. `yesterday` was added.
- `PageHost` no longer closes a page on Escape while focus is in a text field, or when something else handled the key (an open todo card uses Escape to put itself down).
- Plain-text vaults are covered by the unit tests only: a password account is always encrypted, so the browser test runs on an encrypted vault.

Found on the way, fixed:

- On a phone (installed app), "Open as note" went straight back to the board: opening the note closed the page a moment before the home screen was hidden, the Back guard saw nothing open and retired its history entry, and that late `history.back()` then ran the Back handler. The opener now hides the home screen first (`hooks/useAppShellCore.ts`).
- On desktop "Open as note" showed a blank note named `t-…`: the title lives in the frontmatter, which view mode hides. The header now shows the title (above).
- `lib/editorMarkdown.ts` imported its extension patterns from the server-side `lib/markdown.ts`, which imports `node:crypto` since the security hardening (#16), so the Vite dev server showed a blank page after sign-in (production builds dropped the unused import). The patterns are now in `lib/mediaExtensions.ts`.

Fixed after review (2026-12-17):

- Saving from the open card flattened sub-steps (`  - [ ] sub` became `- [ ] sub`) and turned `*`/`+` bullets into `-`. A step now keeps its marker (`Subtask.marker`, `stepDepth`); cards indent sub-steps and keep the note's order when there are any.
- The round Done button, `todo done`, `complete_todo` and `update_todo status:"done"` left a repeating todo's steps ticked for its next round. Every completion now goes through `applyTodoPatch` (`connected-lib/src/todo.ts`), which unticks them when a patch starts the next round. Undo on the board restores the note as it was.
- Deleting a shared note (todo or not) left its link serving the last copy. `DELETE /api/files` now revokes it (`revokeSharesForPath`), and a rename or move takes the link along (`moveSharesForPath`, folders too); the app re-reads share state after tree refreshes.
- In a desktop workspace of several folders every path must start with a folder, so the board loaded nothing and quick add failed. `PluginEnvironment.homeFolder` (the host's default folder for new items) now places `Todos/` inside the first folder; `explorer.hide` accepts a folder one level inside the home folder.
- A tick on the resting card sent only the step's index, so a note changed elsewhere could get the wrong step ticked. It now sends check/uncheck with the step's text (`StepChange.text`): the change goes to the one step with that text, or is refused.

Found on the way, **not** fixed (server, outside this feature):

- `writeFile` in `lib/fileSystem.ts` writes a note in place, not to a temporary file renamed over it, so two simultaneous `PUT /api/files` for one note can leave a mixed or NUL-padded file (seen once in testing, before the board serialized its writes). The board now never sends two writes to one note at once, but two devices or tabs saving the same note at the same moment still could.

## Later

Reminder notifications (need push or a desktop trigger), a calendar view, sharing lists with other people, offline todo edits.
