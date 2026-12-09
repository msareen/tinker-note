# Phase 8 — Local mode & file association

**Goal:** double-click a `.md` file anywhere on the machine and edit it in tinker-note, saving in place on disk, with no account, no server, no vault. It becomes the user's personal local editor.

## Scope
`LocalFsBackend` (renderer) + file service (main). Reuses the whole editor (view/code modes, TipTap, CodeMirror, images, Mermaid), tree, tabs, search.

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
- Cold start with a path in `argv`, a second launch with another path (tab opened in the first window), macOS `open-file` before ready — each covered by a test (OS-level association itself `@manual`).
- Edit → save → file bytes on disk equal the editor's markdown, frontmatter preserved byte-for-byte.
- External edit while clean/dirty behaves per rule; deleted file handled.
- Path-grant tests pass (no read/write outside grants).

## Rollback
Feature-flagged; Local mode off leaves the connected experience identical.

## Open questions
- Line endings: preserve CRLF/LF per file (recommendation: detect on read, preserve on write).
- Large files (>10 MB): open in Code mode only.
