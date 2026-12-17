# Plugins and the web activity ribbon

**Status:** plan, nothing built yet. Decisions taken with the owner on 2026-12-10:

| Question | Decision |
|---|---|
| How are plugins loaded? | **Built-in now, API designed for runtime loading later.** Plugins are TypeScript modules in this repo; the API a plugin sees is shaped so a sandboxed loader can be added without changing plugin code. |
| Terminal on the web? | **Desktop-only.** The terminal plugin declares it needs the desktop host, so the web ribbon never shows it. No server-side PTY. |
| Role of the ribbon? | **View switcher**, as in VS Code: a plugin's ribbon button opens its view in the sidebar or a bottom panel. Desktop-size screens only; mobile is unchanged. |
| Where does plugin data live? | **Per vault**, so it follows the user across devices (not browser localStorage). Custom plugin code later lives in a vault folder, **`.user-plugins/`**. The owner accepts the VS Code-style trust model: a malicious plugin that is allowed to read the vault's data can leak it. |
| How do users get plugins? | A **built-in marketplace**: a catalog screen to browse, install, enable, disable and remove plugins. For now the catalog is the list of plugins that ship with the app; user-installed and remote sources come later. |
| Plugin settings vs user settings? | **Plugin settings live in the ribbon's bottom section**, styled differently from user settings so the two are never confused. **User settings get a full page of their own**, like a note does (not the slide-in pane or a modal), opened as a **tab in the editor area**, and its gear is the **last icon of the ribbon** (the header gear goes away). |
| Ribbon icons reorderable? | **Yes**, by drag and drop within a group; order saved per vault. |
| Command palette? | **In scope.** One palette (Ctrl+Shift+P) over `ctx.commands`, including "open plugin X" and marketplace commands. |

## Where we start from

- `AppHost` (`src/host.ts`) already has `activityItems`, `bottomPanel`, `fileActions`, `menuCommands`, `settingsSections`, `explorerHeader` and `sidebarPanes`. They are **fixed lists, one per shell**, and only the desktop host fills them. `sidebarPanes` is declared but nothing reads it.
- `ActivityRibbon` is mounted only by `AppShellDesktop`; its items can switch the app's mode (Online/Local) but cannot open anything. The web host has no items, so no ribbon is drawn.
- The sidebar is hard-wired to `FileTree`/`ColumnExplorer` + `TreeAiDock`. The bottom panel is a single `bottomPanel?.()` slot under the editor.
- The terminal lives in `desktop/` (`src/renderer/terminal/*` for xterm and its store, `src/main/terminal.ts` for `node-pty`, IPC in `src/shared`). Its file actions, `bottomPanel` and shortcuts are wired by hand in `desktop/src/renderer/main.tsx`. Shared code must never import `desktop/` or `electron` (`desktop/boundary.test.ts`).

## Design

### 1. The plugin contract (`lib/plugins/`, shared)

```ts
interface PluginManifest {
  id: string                       // 'terminal', 'tasks', …  (kebab-case, unique)
  name: string
  version: string
  apiVersion: 1                    // bumped on breaking changes to PluginContext
  /** Plugin is offered only where these hold; otherwise it is listed as unavailable with the reason. */
  requires?: { host?: 'web' | 'desktop'; mode?: 'local' | 'connected'; capabilities?: Capability[] }
  /** What the plugin may touch. Enforced by the context facade (see Security). */
  permissions?: Permission[]       // 'notes:read' | 'notes:write' | 'storage' | 'host:terminal' | …
}

interface Plugin {
  manifest: PluginManifest
  activate(ctx: PluginContext): void | Promise<void>   // register contributions; return nothing else
  deactivate?(): void | Promise<void>
}
```

`PluginContext` is the **only** thing a plugin receives. Every contribution is data plus callbacks, and every `register*` returns a disposer:

| Contribution | Shape | Replaces |
|---|---|---|
| `ctx.ribbon.add({ id, icon, title, order, view? , onSelect?, active? })` | `view` opens a registered view; `onSelect`/`active` keep the existing mode-switch buttons working | `AppHost.activityItems` |
| `ctx.views.add({ id, location: 'sidebar' \| 'bottom' \| 'page', title, content })` | `content` is `{ kind: 'react', render }` today; `{ kind: 'sandbox', entry }` is reserved for the later runtime loader | `sidebarPanes`, `bottomPanel` |
| `ctx.commands.add({ id, title, shortcut?, run })` | one list feeds the menu, the shortcut handler and (later) a command palette | `menuCommands` |
| `ctx.settings.add({ id, title, render })` | | `settingsSections` |
| `ctx.fileActions.add(target => FileAction[])` | | `fileActions` |
| `ctx.notes` | restricted facade (see Security). Built: `list`, `read`, `create`, `write`, `remove`, `move`, `setOrder`, `open`, `onChange`, and (permission `notes:share`) `share`, `unshare`, `sharedPaths`; `search` not yet. Ribbon items can carry a `badge` (`RibbonItemHandle.setBadge`) | direct `NotesBackend` use |
| `ctx.explorer.hide(folder)` | hides a top-level folder from the file explorer until disposed (the Todo plugin's `Todos/`) | — |
| `ctx.storage` | key/value namespaced to the plugin, **stored in the vault** (see "Plugin data in the vault") | ad-hoc `localStorage` keys |
| `ctx.host` | `{ name, platform, mode, capabilities }`, read-only | `getHost()` |

Runtime-readiness rules baked into the types, so nothing has to change later:
icons are **names or inline SVG strings**, never React components; commands are referred to **by id**, never by function reference across the boundary; views are described declaratively; no plugin gets a module import of app internals.

**Registry** (`lib/plugins/registry.ts`): a Zustand store holding plugins, their activation state and their contributions, sorted by `order` then id. Activation is lazy per plugin, errors are caught and surfaced (one bad plugin never blocks the editor), and a disposer set per plugin makes disable/unload clean. Built-ins come from `lib/plugins/builtin.ts`; a shell adds its own through a new `AppHost.plugins: Plugin[]`.

### 2. The ribbon on the web

- `ActivityRibbon` reads the registry, not `getHost().activityItems`. It is rendered by `AppShellDesktop` only, which `AppShell` mounts at `innerWidth >= 1024`, so phones and small tablets keep today's layout with no ribbon.
- The ribbon is no longer empty on web: the file explorer becomes a **built-in `explorer` sidebar view** (today's `FileTree`/`ColumnExplorer` + `TreeAiDock`, moved behind a view without changing their props), so the strip always has at least one entry and later plugins (tasks, reminders) just add more.
- Behaviour: clicking a ribbon item with a `view` opens it in its location; clicking the **active** item collapses the sidebar (VS Code behaviour; `sidebarOpen` already exists in `store/editorStore.ts`). The active sidebar view id persists in localStorage like the sort mode does. The existing Online/Local items keep working through `onSelect`/`active` and sit in the same strip.
- **Drag to rearrange.** Ribbon icons are reorderable by drag and drop (`@dnd-kit/core` is already a dependency; same pattern and 5px mouse activation as the file tree, with a drop indicator between icons and a keyboard alternative: focus an icon and press Alt+Up/Down). Reordering works within a group (the top view group and the bottom group) so the Plugins/Plugin-settings entries can't be dragged into the view buttons and lose their distinct look. The order is saved **per vault** in `.app-state.json` (`plugins.ribbonOrder`, a list of item ids; it holds no sensitive data) so every device shows the same ribbon, with a per-device localStorage copy for first paint. Ids not in the saved list (a newly installed plugin) append at the end of their group by the item's `order`; ids no longer registered are ignored, never deleted from the list, so disabling a plugin and re-enabling it restores its position. A "Reset ribbon order" command goes in the palette. Core items (Explorer) can move but not be hidden. The same drag logic is shared with the Online/Local buttons, so they are reorderable too.
- Sidebar width/resize, drag-and-drop and the sort badge stay inside the explorer view and are untouched.
- **Bottom views** render in a shared `BottomPanelHost` (open state, height, drag-to-resize), moved out of the terminal's own store so every bottom view gets the same chrome.

### 3. The terminal becomes a plugin

- It stays in `desktop/` (xterm, `node-pty` IPC and `terminalStore` can't be imported by shared code) as `desktop/src/renderer/plugins/terminal/`, and the desktop host passes it in `AppHost.plugins`.
- Manifest: `requires: { host: 'desktop' }`. *Changed after phase 4 (owner request): it is offered while connected to a server too.* There the main process, not the page, chooses the folder (the home directory) and asks the user to confirm natively once per page session; Local mode keeps its cwd confinement. On the web it is simply absent from the registry's available list.
- `activate()` registers: a ribbon item, a `bottom` view (the tab strip + xterm content only), commands `terminal.toggle` (Ctrl+\`), `terminal.new` (Ctrl+Shift+\`), and the file actions "Open in Integrated Terminal" / "Open in System Terminal" / "Show in File Explorer" stay with the desktop host's own actions, since they are not terminal-only.
- The main process (`src/main/terminal.ts`) and its security rules (sender checks, cwd containment, max 10, kill on navigation) do not change. `desktop/e2e/workspace.mjs` and `packaged.mjs` must pass untouched; that is the acceptance test for this migration.

### 4. Marketplace, plugin management and plugin settings

- **Catalog.** `lib/plugins/catalog.ts` lists catalog entries: `{ id, name, description, version, author, permissions, requires, source }`. `source` is `'builtin'` today (the plugin ships in the bundle); the type already leaves room for `'user'` (a folder under `.user-plugins/`) and `'remote'` (a registry URL), neither implemented now. The Explorer view is a **core** entry: always on, not removable.
- **Marketplace page** (a full page, like Settings; opened from the ribbon bottom or the palette): search, a card per plugin with description, permissions it asks for, Install/Enable/Disable/Remove, and an "Unavailable: needs the desktop app" state taken from `requires`. Installing shows the permission list and asks for a confirmation, so the trust decision is explicit even for built-ins.
- **Per-vault state.** Which plugins are installed/enabled is stored in the vault, so a second device shows the same ribbon. Removing a plugin disposes its contributions immediately; it asks whether to also delete the plugin's stored data (default: keep).
- **Ribbon bottom section** (below the view buttons, separated, and deliberately **visually distinct from user settings**, e.g. an accent-tinted puzzle-piece/“Plugins” entry and a plugin-settings entry with a different shape and a "Plugin" label, never the gear used for user settings): `Plugins` opens the marketplace; `Plugin settings` opens a page listing each enabled plugin that registered a settings section (`ctx.settings.add`), one panel per plugin. **User settings are the last icon of the ribbon** (a gear, below Plugins and Plugin settings) and open the Settings page as a tab (section 5); the header gear is removed. That icon is pinned: it can't be dragged, so it is always last. The bottom group therefore reads, top to bottom: Plugins (marketplace), Plugin settings, User settings, with the first two reorderable between themselves.
- **Command palette** (`components/ui/CommandPalette.tsx`, Ctrl+Shift+P): fuzzy list over every registered command, grouped by plugin. Built-in commands: `Plugins: Open marketplace`, `Plugins: Enable/Disable …`, `View: Open <view>` (one per registered view, which is how plugins are opened quickly), `Settings: Open`. It replaces nothing else; note search keeps its own shortcut.

### Plugin data in the vault

`.app-state.json` is **plaintext on the server even for an encrypted vault** (it holds recents, ordering and flags, and the server reads it), so it must not hold plugin data such as tasks. Plugin storage therefore uses its own vault files:

- `.plugin-data/<pluginId>/<key>.json`: one file per key, dot-prefixed so the tree, search and sync manifest ignore it like other hidden files. In an encrypted vault each file is an **envelope** written with the same `encryptNote`/`decryptNote` path as a note (record id by path), so the server never sees the contents. Plaintext vaults store plain JSON.
- The plugin-enabled list (not sensitive) goes in `.app-state.json` under `plugins`, which keeps first paint cheap and lets the server-rendered shell know nothing about plugin data.
- **This adds a fourth content class** next to notes, recycled notes and attachments. Each place that walks "everything the vault holds" must learn it, or enabling a plugin quietly breaks encryption guarantees: `lib/vaultScan.ts` (so `running → done` refuses leftover plaintext and Disable refuses leftover envelopes), `lib/crypto/vaultConversion.ts` (enroll/disable both directions, with the read-back verification), `keyring.startRotation`/`rewrapNoteForRotation` (rotation must rewrap them), `lib/crypto/exportZip.ts` (the decrypted backup), `vaultWriteGuard` (`409 no-vault`/`stale-vault`/`vault-encrypted` apply to these writes too), and the CLI/`connected-lib` `sync` (which must not upload them as notes). A new route `GET/PUT/DELETE /api/plugin-data` does the server side with `logAudit` and `invalidateManifestCache` calls as every mutating route has.
- Offline: plugin data is cached in IndexedDB like notes and replayed through the mutation queue; conflict rule is the notes rule, `dirty` beats `mtime`.
- A **`.user-plugins/`** folder (plugin *code*, for custom plugins later) is reserved now and ignored by the tree. Nothing loads from it in this plan; loading arbitrary code from the vault is exactly the runtime-loader design that needs its own security review. It is a different folder from `.plugin-data/` on purpose: data may be encrypted and synced, code may not be trusted.
- Trust model, stated plainly in the docs and in the install dialog: a plugin that has `notes:read` or `storage` can read that data and, if it has any network capability, send it somewhere. The same is true of VS Code extensions; here built-in plugins are first-party, and the permission prompt exists so third-party ones are an informed choice.

### 5. User settings as a full page, with the Vault & Security hub inside it (phase 6; decided 2026-12-11)

**User settings stop being a slide-in pane plus modals and become a page of their own, like a note.** Opening Settings (the ribbon's last icon, `Settings: Open` in the palette) opens a **page tab in the editor area** (a tab kind alongside notes, with a reserved non-file id such as `tinker://settings`, so tab handling, close, reopen-on-reload and the unsaved-changes guard keep working and the URL still stays `/editor`). Marketplace and Plugin settings (section 4) are the same kind of page, so all three share one page frame: a left list of sections, a content column, the app's normal theme. Mobile keeps its own settings flow; the page is the desktop-size design.

Settings page sections (user settings only): **General** (theme, font size, spell check, view preference) · **Vault & Security** · **API & agents** (API keys, "Connect coding agents", remote MCP) · **Activity** (recent changes) · **Account** (email, sign out, admin user management when `isAdmin`) · host-provided sections (`AppHost.settingsSections`, e.g. Desktop, Local files) until they move to plugins. Today's scattered pieces (the pane's API Keys, MCP and Vault groups; `VaultSecurityModal` stacking five unrelated sections; Devices as a second modal; no vault status beyond a small "Action needed") map into this.

**Vault & Security is one section with a status card and sub-tabs:**

- **Status card on top**: encryption on/off (or "running: finish enrolling/disabling"), who can read the notes (*only you* for zero-knowledge, *you and this server* for server-managed), key generation, number of trusted devices, and an "Action needed" banner (unfinished conversion, `serverAccessRevokedAtGen` pending rotation) that jumps to the tab that fixes it.
- **Tabs**: *Overview* (status + enrollment, or "Enable encryption" when there is no vault) · *Devices* (today's `DevicesModal` content) · *Password & recovery* (`PasswordChangeSection`, `RotationSection`, recovery key) · *Access* (server-managed, API keys, remote MCP) · *Danger zone* (**Disable encryption**, visually separated, red, hidden for `login-password` accounts as today).
- Pure reuse: `EnrollmentSection`, `ServerManagedSection`, `PasswordChangeSection`, `RotationSection`, `DisableSection`, `DevicesModal` and `ApiKeysModal` bodies move into panels unchanged. **No crypto, store or API change**; new code is the page frame, the tab-kind support in `store/editorStore.ts`, and a status selector over `useVaultStore`. Gating (`caps.vault`, `hasVault`) stays exactly as in `SettingsPaneContent`; Local mode and hosts without the `vault` capability see none of it.
- Acceptance: every action reachable today is still reachable (a checklist in the PR), the status card matches `.vault.json` for a plaintext, an encrypted zero-knowledge, a server-managed and a half-converted vault, the page tab survives reload and the unsaved-changes guard, and the e2ee-tests recipes still pass.


## Security

- Built-in plugins are first-party code in the app bundle; **permissions are not a security boundary for them**, they exist so the API is already least-privilege when third-party plugins arrive. Say so in the docs; do not market it as sandboxing.
- Plugins never receive the keyring or Vault Key. `ctx.notes` is implemented in shared core on top of the existing backend + keyring path, so for an encrypted vault the plugin sees plaintext only while unlocked and cannot read when locked, exactly like the editor. An encrypted vault's search stays client-side.
- `ctx.notes.write` goes through the normal create/update path, so the activity log, `invalidateCache()`, the offline queue and the vault write guards all still apply. No plugin API bypasses `lib/backend/`.
- A boundary test (like `lib/backend/boundary.test.ts`) fails the build if anything under a plugin directory imports `lib/crypto/*`, `lib/backend/*` internals, `electron` or (for shared plugins) `desktop/`.
- A future runtime loader is out of scope but constrained now: sandboxed iframe with a message channel and `ctx`-shaped RPC, CSP-restricted, no Vault Key or session cookie exposure, plugin code never in the main origin. That needs its own design review before it ships.

## Phases

1. **Registry and contract.** `lib/plugins/{types,registry,context}.ts`, unit tests under `bun test` (register/dispose ordering, `requires` gating, a throwing `activate`, disable cleanup). No UI change yet.
2. **Explorer view and the web ribbon.** Wrap the sidebar contents as the built-in `explorer` view; make `ActivityRibbon` registry-driven; collapse-on-active-click; `BottomPanelHost`. Web gains the ribbon at ≥1024px; mobile unchanged. Verify in the browser at both widths and with an encrypted vault.
   - *Status:* built. Deviations: `BottomPanelHost` moved to phase 4 (nothing consumes it before the terminal plugin); the saved ribbon order is in localStorage for now and moves into the vault with phase 5; `AppHost.activityItems` is bridged onto the registry by `lib/plugins/hostBridge.ts` until phase 3. Regression test: `e2ee-tests/web-ribbon.mjs` (plus `desktop/e2e/{start,workspace}.mjs`, unchanged and passing).
3. **Move the host's lists onto the registry.** `activityItems`, `bottomPanel`, `settingsSections`, `menuCommands`, `fileActions` become registrations; keep `AppHost` fields as a thin compatibility shim for one release, then delete them and the dead `sidebarPanes`.
   - *Status:* built. `AppHost` lost `sidebarPanes`, `menuCommands` (both had no consumers), `settingsSections`, `activityItems` and `fileActions`; a shell now passes `plugins: Plugin[]` (the desktop's is `desktopPlugin.tsx`, a core plugin carrying the mode buttons, settings sections and file actions). No compatibility shim was kept: the desktop app is in this repo and was migrated in the same change, and `hostBridge.ts` was deleted. **`bottomPanel` stays on `AppHost` until phase 4**, because the shared `BottomPanelHost` that replaces it arrives with the terminal plugin.
4. **Terminal plugin.** As described above; desktop e2e must pass unchanged.
   - *Status:* built. `desktop/src/renderer/terminal/terminalPlugin.tsx` (ribbon button, bottom view, commands, native-menu hookup, kills shells on deactivate); shared `BottomPanelHost` + `store/bottomPanelStore.ts` (the old `terminal-panel-height` setting is still honoured); generic command shortcuts (`lib/plugins/shortcuts.ts`, `useCommandShortcuts`); `AppHost.bottomPanel` removed. The view starts a shell when it appears with none running, so the ribbon button needs no special case. The file-tree actions ("Open in Integrated Terminal" etc.) stay in the desktop shell plugin. Tests: `desktop/e2e/workspace.mjs`, `connected.mjs`, `e2ee-tests/web-ribbon.mjs`.
5. **Plugin data, the catalog and the marketplace.** `/api/plugin-data` and `.plugin-data/` (with the encryption-class work listed under "Plugin data in the vault": scan, conversion, rotation, export, write guards, CLI sync), `lib/plugins/catalog.ts`, per-vault enabled list in `.app-state.json`, the marketplace page, the ribbon's bottom section (Plugins, Plugin settings) and the command palette. This is the riskiest phase; it needs the e2ee suites re-run in all four vault states.
   - *Status, step 1 of 5 (storage) built:* `/api/plugin-data` + `.plugin-data/`, `ctx.storage` (permission-gated, encrypted in an encrypted vault), the `pluginData` capability, and the fourth content class in scan / conversion / rotation (`rotatePluginData`) / export / write guard / audit; `ctx.views.show|hide|isShown` (added because the new `lib/plugins/boundary.test.ts` caught the terminal importing `store/bottomPanelStore`); browser e2e `e2ee-tests/web-plugin-storage.mjs`. Deviations: no IndexedDB cache or mutation-queue replay for plugin data yet (calls fail with `offline`); desktop Local mode has no plugin storage (`pluginData: false`); `ctx.notes` and the `notes:*` permissions are not built. *Step 2 built (marketplace):* a fixed, built-in catalog (the plugins the app registers; `lib/plugins/catalog.ts`), per-vault choices `enabled | disabled | removed` in `.app-state.json` (`plugins`, `GET/PUT /api/app-state/plugins`, `NotesBackend.pluginStates`; desktop Local mode keeps them in localStorage per folder), a `MarketplacePage` (search, install with a permission dialog, disable/enable, remove with "also delete its data", default keep), and a host-owned core plugin `plugins` that puts an accent-tinted Plugins button in the ribbon's bottom group and a `Plugins: Open Marketplace` command. New manifest fields `author` and `defaultEnabled` (false = must be installed). Deviation: the app shows one document at a time, not a tab strip, so the marketplace is a *page* (`store/pageStore.ts`, `PageHost`) that covers the editor area until closed or a note is opened (the note stays mounted); Settings will reuse it in phase 6. Browser e2e: `e2ee-tests/web-marketplace.mjs`. *Still to do in phase 5:* ribbon order in the vault instead of localStorage, command palette, `.user-plugins/` reservation.
6. **User settings page + Vault & Security hub** (section 5). Page-tab kind in the editor store, the shared page frame, then move each section in. Retire `SettingsPaneContent`'s modals once every action is reachable on the page.
7. **Skill + docs.** `.agents/skills/tinkernote-plugin/SKILL.md` (and the `.claude/skills/` pointer stub, per the repo convention): when to use it, the manifest and context API with `lib/plugins/types.ts` as the single source of truth, a minimal template plugin, how to add it to `builtin.ts` and the catalog, storage and the encrypted-vault rules, the boundary rules, how to test it (registry unit test, browser check at ≥1024px and mobile). `AGENTS.md` and `code-structure.md` get a "Plugins" section.

*Status (2026-12-16): `ctx.notes` built* for the Todo plugin (`feature/todo-plugin/design.md`): `lib/plugins/notes.ts` (pure, tested against `MemoryBackend` in `notes.test.ts`) + `components/plugins/notesHost.ts` (the real backend, keyring, tabs and IndexedDB caches), gated by `notes:read`/`notes:write`; errors carry a `code`. Writes refuse with `conflict` while the note has unsaved edits in a tab or unsynced local edits, refresh a clean open tab, and carry tabs and record ids across a move. Change events go through `lib/vaultEvents.ts` (the tree refresh, editor saves and plugin writes emit; the tree refreshes on a plugin write). Also new: `ViewSpec.location: 'page'` (a plugin page in the editor area, `pageStore` `view:<id>`), `RibbonItemSpec.mobile`/`shortTitle` (the phone's bottom nav bar, `components/layout/MobileNavBar.tsx`) and `ctx.explorer.hide`. Plugins now start in the mobile shell too. Deviations: reads are cached in memory per plugin by the listing's `mtime:size`, not in `noteCache`; no `search`; no offline queue (`offline` error).

Reminders and tasks are the intended first consumers but are **separate pieces of work**. Their data now has a home (`ctx.storage` / `.plugin-data/`); what remains is, for reminders, how a notification fires when the app isn't open, and whether tasks are also exposed to the CLI/MCP. This plan only has to make sure the contract can carry them.

## Tests and acceptance

- `bun test`: registry, `requires` gating, disposers, boundary test.
- Web, desktop width: ribbon visible with Explorer; switching/collapsing works; file tree behaviour (drag, sort, context menu) unchanged; unlocked and locked encrypted vault.
- Web, below 1024px: no ribbon, layout identical to today.
- Desktop: `desktop/e2e/{start,workspace,packaged}.mjs` pass; terminal absent in Online mode and on web.
- Plugin data: round-trips for a plaintext, an encrypted zero-knowledge and a server-managed vault; Enable/Disable encryption and Vault Key rotation convert/rewrap it; the decrypted export includes it; the server never holds plaintext for an encrypted vault (header-only scan sees envelopes).
- Marketplace: install, disable, remove (with and without data), and the same ribbon on a second device.
- Command palette: opens with Ctrl+Shift+P, lists commands by plugin, `View: Open <view>` works.
- `bun run typecheck` and `bun run build` stay clean.

## Resolved

- Plugin data persists **in the vault** (`.plugin-data/`, encrypted with the vault); plugin code later in `.user-plugins/`.
- A built-in marketplace now; user/remote sources later.
- Plugin settings in the ribbon's bottom section, visually distinct; user settings get their own full page.
- Command palette in scope.

## Review log (all open questions are resolved)

1. ~~Plugin data and encryption~~ **Decided 2026-12-11: encrypted `.plugin-data/` files**, handled as a fourth content class (see "Plugin data in the vault"). Plugins that prefer markdown can still use `ctx.notes`.
2. ~~Where do the Settings, Marketplace and Plugin-settings pages open?~~ **Decided 2026-12-11: as a tab in the editor area next to notes** (section 5).
3. ~~Online/Local mode buttons~~ **Decided: they stay in the top group** and are reorderable like the others; the pinned last icon is user settings.