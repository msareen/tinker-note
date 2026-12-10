# Phase 8 — Local mode & file association

**Goal:** double-click a `.md` file anywhere on the machine and edit it in tinker-note, saving in place on disk, with no account, no server, no vault. It becomes the user's personal local editor.

## Scope
Desktop-only (D9). `LocalFsBackend` and all Local mode UI live in `desktop/src/renderer/local/`, the file service in `desktop/src/main/`; they plug into the shared app through `AppHost`. Nothing here is added to root shared code; if a shared component needs a hook, add a seam there. Reuses the whole editor (view/code modes, TipTap, CodeMirror, images, Mermaid), tree, tabs, search.

**It is a plain editor: no login, no encryption.** Local mode never mounts the auth session, `UnlockGate`, the keyring, the sync loop or any `/api` call. Files are read and written as plain text on disk, exactly as another editor would. The *same* components run in both places, unchanged:

| Reused as-is from shared code | Notes for Local mode |
|---|---|
| `WysiwygPane` (TipTap: tables, task lists, highlight, colour, links, code blocks, Mermaid, image resize, toolbar, floating actions) | image paste goes through the `AppHost` handler: saved next to the note, relative link inserted |
| `EditorPane` (CodeMirror code mode) + `Toolbar` | none |
| view/code toggle, frontmatter hidden in view mode and preserved on save (`rawFrontmatterRef`, `lib/editorMarkdown`) | none |
| tabs (`editorStore`), autosave timers + `Ctrl+S`, settings (theme, font size, spell check) | autosave writes to disk |
| `FileTree`/`TreeNode`/`ColumnExplorer`, context menu (new/rename/delete/move, drag-and-drop), local sort view | tree comes from `LocalFsBackend`; delete goes to OS trash |
| search modal | backend `search` capability = filesystem scan in main |

Features that need a server stay hidden via `capabilities`, not removed from the components: publish, share, recycle bin, vault security, devices, API keys, activity log, AI docks (they call `/api/ai/*`; available only when a server is connected).

## Tasks
1. **File association** in `electron-builder.yml`: `.md`, `.markdown`, `.mdown` (+ `.txt` as "Open with" only, not default). Windows: path from `process.argv` on cold start and `second-instance`; macOS: `app.on('open-file')` registered before `ready`, queued until the window exists; Linux: `.desktop` MIME entry. Opening a file when the app is already running opens a tab in the existing window.
2. **Grants.** The renderer never sends arbitrary paths. A path becomes usable only after the user opened it (OS association, File → Open…, drop) or opened its folder as a workspace; main keeps a grant list (canonical, symlink-resolved real paths) and every IPC call checks containment. Test traversal, symlink escape, UNC paths, Windows reserved names, case-insensitive FS.
3. `LocalFsBackend`: `tree()` for an opened workspace folder (md files + folders, hidden excluded, same node shape as the API), `read/write/rename/remove/mkdir/rmdir`, `mtime` from the filesystem, atomic writes (tmp + rename, reuse the `lib/atomicWrite.ts` approach) with a `bak` safety copy on first save of a session.
4. **Modes of opening:** *single file* (tree shows just that file's folder collapsed to the file, or a minimal "Open file" layout) vs *workspace folder* (File → Open Folder…). Remember recents (MRU list in `userData`, with a "clear" and a cap), reopen last session optionally.
5. **External changes:** `chokidar` (AGENTS.md put watching out of scope for v1 of the web app; it is in scope here) watches opened files; clean tab ⇒ reload silently; dirty tab ⇒ non-destructive "File changed on disk" bar with Reload / Keep mine / Compare (rule mirrors the sync rule: **local dirty beats disk**). File deleted/moved externally ⇒ tab marked, "Save As" offered.
6. **Capabilities for local:** no Publish/Share/Recycle (use OS trash via `shell.trashItem` for delete), no sync loop, no vault UI, search = filesystem scan in main (ripgrep-like, streaming results, ignores hidden, respects workspace), ordering/pin/recent stored in `userData` (not in the user's folder, to avoid litter) keyed by workspace.
7. Media in local mode: images referenced relatively (`![](./img.png)`) render via a `local-media://` handler restricted to the grant list; pasting an image saves it next to the note (`<note-name>.assets/…`) and inserts a relative link. `media://` refs only exist in a vault (see Phase 9 for conversion on import).
8. Frontmatter, view/code round-trip, autosave (30 s debounce + 60 s interval, `Ctrl+S`) behave exactly as in the web editor; autosave writes straight to disk with the atomic path above. Unsaved-changes guard on quit.
9. Title-bar/`document.title` shows the file; "Reveal in Explorer/Finder", "Copy path".
10. Gherkin `14-desktop-local-mode.feature` + Stagehand suite on the `desktop-local` target; Playwright-Electron for process-level cases (argv, `open-file`, second instance). Tag web scenarios that don't apply `@connected-only` so they are skipped here, and run `@desktop-applicable` editor/tree/search scenarios against Local mode.

## Acceptance
- **No login, no encryption:** a fresh install with no server configured opens a `.md` file straight into the editor; no sign-in screen, no vault/password prompt, no network request (asserted by a network log), and the file on disk stays plain Markdown (never an envelope).
- **Same editor:** the WYSIWYG and code-mode Stagehand editor scenarios (tables, task lists, images, Mermaid, frontmatter round-trip, autosave) run unchanged on `desktop-local` and match `web-prod`.
- Cold start with a path in `argv`, a second launch with another path (tab opened in the first window), macOS `open-file` before ready — each covered by a test (OS-level association itself `@manual`).
- Edit → save → file bytes on disk equal the editor's markdown, frontmatter preserved byte-for-byte.
- External edit while clean/dirty behaves per rule; deleted file handled.
- Path-grant tests pass (no read/write outside grants).

## Rollback
Local mode is confined to `desktop/`, so the web app is unaffected by construction; within desktop it is feature-flagged, and off leaves the connected experience identical.

## Open questions
- Line endings: preserve CRLF/LF per file (recommendation: detect on read, preserve on write).
- Large files (>10 MB): open in Code mode only.

## Status (react-migration branch)

**Built and verified** (unit tests in `desktop/src/main/local/local.test.ts`, 18+ cases; real-Electron run `desktop/e2e/local.mjs`, 25 checks, all pass on Windows)
- Grants (real-path containment, UNC refused, junction/symlink escape refused, reserved names, ADS, traversal, case-insensitive on Windows) and `LocalFs` (tree/read/create/update/rename/remove-to-trash/mkdir/rmdir/copy, atomic write, `.bak` on first save per session, frontmatter and CRLF preserved).
- Single-file mode (only that file granted) and folder mode; recents (MRU 12, clearable); per-location caches (`setDbName`) and saved order/pins in `userData`.
- Open from `argv` (cold start), `second-instance`, macOS `open-file` (registered before `ready`; **not run on macOS**), File → Open Folder/File dialogs; two-phase switching with a native "Unsaved changes" veto (also on window close).
- `LocalFsBackend` behind `NotesBackend` (`capabilities`: no sync, vault, publish, recycle, media). No session, unlock gate, sync loop or `/api` call in Local mode — asserted by a request log (needed `capabilities.publish` gates on blog/share status fetches and a `StaticSessionProvider` seam in the shared auth client).
- chokidar watcher → clean tab reloads silently; dirty tab raises the existing conflict dialog (local dirty beats disk); tree refresh via `tinker:tree-invalidated`.
- Electron has no `window.prompt`: `AppHost.promptText` seam (default = browser prompt) with an in-page dialog for desktop; rename and the link toolbar button use it.
- Relative images next to the folder root render via `app://` fallback restricted to granted real paths.

**Not done / not verified**
- Image paste into a local note; full-text search over the folder (only cached notes); images relative to a note inside a sub-folder; "Compare" in the conflict bar (existing dialog has Keep mine / Take server's only); `.txt` open-with default behaviour; "reopen last session"; large-file (>10 MB) Code-mode fallback; line-ending detection beyond not touching bytes the editor doesn't change.
- OS-level file association (installer registration) was not exercised; macOS and Linux were not run at all.
