# Phase 1 — Vault file confinement (S-01)

**Goal:** nothing a user can write into their vault, or into the metadata files inside it, can make the server touch a file outside that vault, and users cannot write the server's own metadata through the notes API.

## Background
Two flaws combine:
- `/api/files` (POST/PUT/DELETE), `/api/files/rename` and `/api/files/copy` accept any path inside the vault, including dot-files, because `rejectedVaultWrite` only checks note extensions and `resolveSafePath` only checks containment. A user can write `.recycle/.recycle.json` and `.media.json`.
- The server then reads file names out of those files and joins them with `path.join` without a check: `lib/recycle.ts` (restore, purge, `GET /api/recycle?id=`, `PUT /api/recycle`) and `lib/media.ts` (`deleteMediaEntry`, `replaceMediaContent`, reached through `PUT /api/media`).

A demonstrated unit-level proof of concept read and deleted the organizer-root `.users.json`. The same primitive reaches other users' vaults and `.env.local`.

## Tasks
1. **Central policy** in `lib/fileSystem.ts`:
   - `resolveUserPath(rel, baseDir)`: `resolveSafePath` plus rejection of any segment starting with `.`, of empty/`.`/`..` segments, of NUL and backslashes, and of paths over a length cap. Returns a typed error the routes map to `400 invalid-path`.
   - `resolveInternalPath(rel, baseDir)`: today's `resolveSafePath` behaviour, named for the server's own use of its dot-files.
   - Switch every route that takes a user path to `resolveUserPath`: files, files/rename, files/copy, folders, recycle, media upload/replace/delete, blog/share publish inputs, plugin-data (which has its own stricter validator; keep it).
   - Make `resolveSafePath` compare with the platform's case rules on Windows/macOS so `C:\Vault` vs `c:\vault` cannot slip the `startsWith` check.
2. **Metadata read-side validation** (`lib/recycle.ts`, `lib/media.ts`): a `parseRecycleIndex`/`parseMediaIndex` that validates every entry (types, `path.basename(name) === name`, no separators or `..`, length cap) and drops invalid ones, logging the drop. Every use of an entry name goes through `resolveInternalPath(name, dir)` as well (belt and braces).
3. **Stop users writing server metadata:** the notes API refuses writes whose target is a hidden segment (task 1 does this); the server's own writers (`recycle.ts`, `media.ts`, `appState.ts`, `vaultStore.ts`) keep using `resolveInternalPath`.
4. **Remote MCP keys** reach `/api/files` too; confirm they cannot now write `.vault.json` or `.app-state.json` (flipping `remoteMcpEnabled`). Add a test.
5. **Detection:** run `scripts/audit-vault-metadata.ts` (Phase 0) against the live vault before and after deploy.
6. **Audit log:** a rejected hidden-path write is logged with `logAudit(…, 'rejected-path', path)` (path only; never content).
7. **Docs:** AGENTS.md "API Layer" gets a line on the dot-segment rule; the CLI's `sync` already never sees hidden folders, so no CLI change.

## Compatibility
- Existing notes and folders never start with `.` (the tree already excludes them), so valid use is unaffected.
- A user who legitimately keeps a note inside a hidden folder (not possible through the UI) would lose that; call it out in the release notes.
- `.plugin-data/<plugin>/<key>.json` stays reachable only through `/api/plugin-data`.

## Tests (all named `S-01: …`)
- Recycle: restore/purge/read/replace with `fileRecycleName` of `../../.canary`, an absolute path, `a/b`, and a Windows `..\\x`; each is refused or dropped and the canary is unchanged.
- Media: the same for `deleteMediaEntry` and `replaceMediaContent`.
- `PUT /api/files` with `.recycle/.recycle.json`, `.media.json`, `.vault.json`, `a/.hidden/x.md`, `%2e%2e`, mixed separators: `400`.
- Rename/copy onto and off hidden targets: `400`.
- A normal restore, purge, media upload and delete still work (regression).
- Case-variant paths on Windows.

## Acceptance
- All S-01 tests pass; the Phase 0 `test.failing` for S-01 are converted to normal tests.
- `bun test`, `bun run typecheck`, `bun run build` pass; `e2ee-tests` smoke against a throwaway server still passes (create, edit, rename, delete, recycle, restore, media upload).
- `scripts/audit-vault-metadata.ts` reports nothing on the live vault after deploy (or the owner has reviewed what it found).

## Rollback
Revert the PR; the data formats are unchanged. Entries dropped on read stay in the file until the next write, so reverting loses nothing.

## Open questions
- Should the server also quarantine (move aside) a `.recycle.json` that contained an invalid entry, for forensics? Recommendation: keep a `.recycle.json.rejected` copy once, then continue.

## Status
**Implemented, uncommitted** (2026-12-13). `lib/fileSystem.ts`: `resolveInternalPath` (the old behaviour, now case-insensitive on Windows/macOS), `resolveUserPath`/`assertUserPath`/`isValidUserPath`, `InvalidPathError`, `isSafeStoredName`. Every notes route (files GET/POST/PUT/DELETE, rename, copy, folders, publish, share) refuses a hidden/traversing path with `400 invalid-path` and logs `rejected-path`. `lib/recycle.ts` and `lib/media.ts` validate every entry on read (`parseRecycleIndex`/`parseMediaIndex`, drop + `.rejected` copy once, per the recommendation above) and join names only through `resolveInternalPath`. 39 tests in `lib/vaultConfinement.test.ts`.

Deviations from the plan:
- `%2e%2e` is refused only as a segment *prefix* (`/^%2e/i`), since a literal folder named `%2e%2e` cannot traverse.
- A trailing `/` is tolerated (`folder/`); `a//b` is not.
- On Windows a `:` in a client path or stored name is refused (drive-relative paths, NTFS streams); on Linux/macOS it stays legal ("Meeting: Q4.md").
- Importing a dropped folder that contains dot-folders (`.obsidian/`, `.git/`) now reports those files as failed (`invalid-path`) instead of writing invisible hidden files. Call this out in the release notes.
- Remote MCP keys reach `/api/files` too: covered by the `.app-state.json` / `remoteMcpEnabled` test (the refusal is path-based, so it holds for every credential type).
- Task 5 (run the detection script on the live vault before and after deploy) is the owner's.
