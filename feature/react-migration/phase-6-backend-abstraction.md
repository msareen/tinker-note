# Phase 6 — Backend abstraction (`NotesBackend`)

**Goal:** everything above the network line depends on an interface, so Local mode (Phase 8) is a second implementation, not a fork. Behaviour with `HttpBackend` is byte-for-byte what ships today.

## Why first
Today `fetch('/api/…')` is called directly from hooks, stores, `lib/offlineMutations`, `lib/noteCache`, the sync loop, the file tree, media upload, search, recycle, order, AI docks, etc. Adding a second storage means touching all of them once; do it as a pure refactor under the parity gate.

## Interface (draft)
```ts
interface NotesBackend {
  kind: 'http' | 'local'          // 'local' is implemented in desktop/ only (D9)
  capabilities: { search: 'server'|'local'; media: boolean; publish: boolean;
                  recycle: boolean; sync: boolean; vault: boolean; ordering: boolean }
  tree(): Promise<TreeNode[]>                       // GET /api/files
  read(path): Promise<{ content: string; mtime: number }>
  write(path, content, opts?: { mtime?, create?, placeAtTop? }): Promise<{ mtime: number }>
  rename(from, to): Promise<void>
  remove(path): Promise<void>                       // → recycle bin when supported
  mkdir(path) / rmdir(path)
  manifest?(): Promise<Record<string,{mtime:number}>>   // sync only
  media?: { upload, url, remove }
  watch?(cb): Unsubscribe                           // local only
}
```
Errors are typed (`NotFound`, `Exists`, `VaultEncrypted`, `StaleVault`, `Offline`, `NoVault`) mapping the server's `error` codes, so UI branches on a code, not a string.

## Status (2026-12-09)
Done: all tasks below. Deviations from the draft: `order`/`pin` and `recents` joined the interface (Local mode needs them); `NotesBackend` returns typed results instead of throwing; the sync engine, mutation queue and offline mutations moved to `lib/backend/sync/` while the IndexedDB note/doc caches stayed in `lib/` because search and instant-open use them too; 401 handling is an injected handler (`reportUnauthorized`). Auth, keys, blog/share, AI, admin and the vault-skip/remote-mcp flags stay direct (`ServerApi` was not introduced as a separate object).

## Tasks
1. Inventory all `fetch('/api/…')` call sites (grep) and group them by domain: files/folders, media, recycle, order/app-state, search, manifest/sync, vault/keys/auth, AI, blog/share. Only **notes-domain** calls go behind `NotesBackend`; auth, vault, keys, AI, blog stay on a separate `ServerApi` (they only exist when connected).
2. Implement `HttpBackend` wrapping the current calls, including `cache: 'no-store'`, `placeAtTop`, the `mtime` pass-through, `409`/`404` mapping, and the E2EE boundary (encrypt/decrypt stays where it is today: callers encrypt before `write`, decrypt after `read`; the backend transports opaque text).
3. Provide the backend by React context + a non-React getter for libs (`lib/activeBackend.ts`), selected at startup.
3a. **`AppHost` seam (D9).** `src/host.ts` defines the registry desktop plugs into (extra backends, sidebar panes, menu commands, file-open handlers, settings sections, title provider, image-paste handler) and a default web host. `WysiwygPane`'s image paste goes through the host's handler, defaulting to today's `useMediaUpload`. Shared code gets no `LocalFsBackend` and no Electron awareness.
3b. **Editor independent of auth and vault.** The editor, tree, tabs and settings must mount with no session and no vault: move `useSession`/`signOut` (`useAppShellCore`, `useSyncLoop`) and `UnlockGate`/keyring use behind `HttpBackend`/the connected shell, so a backend without `capabilities.vault` renders the editor directly. Test: the editor and tree hooks run in `bun test` against `MemoryBackend` with no auth or keyring.
4. Capability gating: UI hides or disables Publish/Share/Recycle/Sync/Vault Security when `capabilities` says so (used by Local mode).
5. Move `useSyncLoop`, `mutationQueue` and the IndexedDB caches under `HttpBackend` (they are a transport concern); `LocalFsBackend` has none of them.
6. Add a `MemoryBackend` for unit tests (fast, no server) and port a few existing hook tests to it.

## Acceptance
- No behaviour change: Stagehand/Gherkin 10–12 and the offline/E2EE suites equal the baseline.
- `grep "fetch('/api/files\|/api/folders\|/api/recycle\|/api/media" components hooks store` hits only `HttpBackend`.
- Boundary check in CI: no import of `desktop/` or `electron` from `src/ components/ hooks/ store/ lib/`.
- `MemoryBackend` runs the editor/tree hooks in `bun test`.

## Regression
Pure-refactor gate: the full suite diff against the pre-refactor run must show zero `NEW-FAIL`. Add a lint rule/CI grep forbidding direct `/api/files|folders|recycle|media` fetches outside `HttpBackend`. Contract tests for `MemoryBackend` vs `HttpBackend` (same operations, same results) so `LocalFsBackend` can be held to the same suite.

## Rollback
Pure refactor; revert the merge.

## Open questions
- Does search belong on the backend (server grep vs local decrypted search vs filesystem grep in main)? Recommendation: yes, `capabilities.search` chooses the strategy.
