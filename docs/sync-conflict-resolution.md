# Sync & Conflict Resolution

How the app keeps local edits and server data in sync without data loss.

## Files involved

| File | Role |
|------|------|
| `lib/docCache.ts` | IndexedDB ops + `resolveSync()` — all logic, no side effects |
| `hooks/useOpenFile.ts` | Calls `resolveSync`, applies store + IDB side-effects |
| `hooks/useEditor.ts` | Calls `updateDocOnEdit` on keystroke, `updateDocOnSave` on successful PUT |
| `hooks/useFileTree.ts` | Calls `clearAllDocs()` when user clicks Refresh |
| `store/editorStore.ts` | `conflict: ConflictState | null` drives the dialog; `isRevalidating` drives the bar |
| `components/ui/RevalidationBar.tsx` | Thin blue shimmer at top of screen while background fetch is in flight |
| `components/ui/ConflictDialog.tsx` | Modal shown when user must choose between local and server versions |

---

## IndexedDB schema

DB: `tinker-note-docs` · Store: `documents` · Key: `path`

```ts
interface DocRecord {
  path: string
  content: string
  serverMtime: number            // Unix seconds — from last successful server sync
  localMtime: number             // Unix seconds — Date.now()/1000 at last local edit
  isDirty: boolean               // true = unsaved local edits exist
  editStartServerMtime?: number  // serverMtime captured at first dirty keystroke;
                                 // cleared on save; used as conflict baseline
}
```

---

## How a file is opened

### IDB hit (return visit)
1. Show cached content immediately — no spinner.
2. Set `isRevalidating = true` → blue shimmer bar appears.
3. Fetch server in background (`GET /api/files?path=`).
4. Call `resolveSync()` with cached record + server response + current tab state.
5. Act on the decision (see below).
6. Set `isRevalidating = false` → bar disappears.

### No IDB record (first visit)
1. Show full-screen spinner (`isLoadingFile = true`).
2. Fetch server.
3. Write IDB record, open tab, clear spinner.

---

## Conflict resolution — `resolveSync()` decision tree

All logic lives in `lib/docCache.ts` as a **pure function** (no store access, no side effects).

```
resolveSync(cached, serverContent, serverMtime, localContent, isDirty) → SyncDecision
```

```
serverMtime <= cached.serverMtime
  → noop  (server unchanged since last sync)

!isDirty
  → server-wins  (tab is clean, always trust server)

serverContent === localContent
  → clear-dirty  (save already landed, just sync mtime)

serverMtime <= editStartServerMtime
  → local-wins   (server didn't change after editing began — no real conflict)

serverMtime > editStartServerMtime   ← REAL CONFLICT
  serverContent.length >= localContent.length  → server-wins  (server has more, silent)
  localContent.length  >  serverContent.length → conflict-prompt  (user decides)
```

### Why `editStartServerMtime` — not `localMtime`

`localMtime = Date.now()` advances the instant the user types. Comparing
`localMtime > serverMtime` is always true during an editing session — it cannot
tell us whether the server actually changed. `editStartServerMtime` is the
`serverMtime` at the moment editing began (captured on the first `markDirty`
call, preserved across all subsequent keystrokes). Comparing
`serverMtime > editStartServerMtime` answers: **"did the server change after
the user started editing?"** — that is the real conflict condition.

### `editStartServerMtime` lifecycle

| Event | What happens |
|-------|-------------|
| First dirty keystroke | `editStartServerMtime = current serverMtime` |
| Subsequent keystrokes | `editStartServerMtime` unchanged (base preserved) |
| Successful save | `editStartServerMtime = undefined` (edit session over) |
| Page refresh (Refresh button) | Entire IDB cleared; fresh start on next open |

---

## SyncDecision actions

| Action | Store effect | IDB effect |
|--------|-------------|-----------|
| `noop` | — | — |
| `server-wins` | `updateTabContent(content, mtime)` | full record update, `isDirty=false` |
| `clear-dirty` | `markSaved(mtime)` | `isDirty=false`, mtimes synced |
| `local-wins` | — | `serverMtime` updated to latest |
| `conflict-prompt` | `setConflict({...})` | `serverMtime` updated (no content change) |

---

## ConflictDialog

Shown when `conflict !== null` in the store (triggered by `conflict-prompt`).

- **"Keep mine"** — closes dialog, tab stays dirty. Auto-save will push local content to server on the next save cycle.
- **"Take server's"** — replaces tab content with server version, clears dirty, updates IDB, closes dialog.

The dialog shows char counts for both versions so the user can make an informed choice.

---

## Save flow (hooks/useEditor.ts)

```
handleChange(content)
  → markDirty(path, content)          [store]
  → updateDocOnEdit(path, content)    [IDB: localMtime=now, isDirty=true,
                                             editStartServerMtime set on first edit]
  → debounce 2s → save()

save(path, content)
  → PUT /api/files  →  { ok: true, mtime }
  → markSaved(path, mtime)            [store]
  → updateDocOnSave(path, mtime)      [IDB: isDirty=false, editStartServerMtime cleared]

  on failure:
  → IDB unchanged (localMtime already up to date from updateDocOnEdit)
  → isDirty stays true in store + IDB
  → auto-save interval retries every 10s
```

---

## Refresh button (hooks/useFileTree.ts)

1. `clearAllDocs()` — wipes entire IndexedDB store.
2. `fetch /api/files?invalidate=1` — clears server-side file tree cache.
3. Next file open will be a "first visit" (full spinner, fresh server fetch, IDB repopulated).
