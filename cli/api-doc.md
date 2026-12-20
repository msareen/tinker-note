# tinkernote API reference

Generated from JSDoc comments in `tinker-api.ts` and `tinker-note-cli.ts` by `scripts/generate-api-docs.mjs` (`npm run docs`). Do not edit by hand — re-run the script after changing the source JSDoc.

This is the public, supported surface only — internal helpers are omitted.

`tinker-api.ts` is the programmatic entry point (`@msareen/tinker-note-cli/api`). `tinker-note-cli.ts` has no module exports — its entries document the CLI's command handlers (one per subcommand), not importable functions.

## tinker-api.ts

#### `TinkerApiError` (class)

```ts
export class TinkerApiError extends Error {
    readonly status: number;
    readonly body: unknown;
    constructor(message: string, status: number, body?: unknown);
}
```

Thrown when the server responds with a non-ok HTTP status.


#### `TinkerConfigError` (class)

```ts
export class TinkerConfigError extends Error {
    constructor(message: string);
}
```

Thrown when config is missing/invalid (env vars, private key, etc).


#### `Config` (interface)

```ts
export interface Config {
    apiUrl: string;
    email: string;
    keyId: string;
    privateKey: string;
    timeoutMs?: number;
    x25519PrivateKey?: Buffer;
    remoteMcp?: boolean;
    expiresAt?: number;
}
```

Fully-resolved credentials/config needed to talk to a tinker-note server.


#### `decodeTinkerToken`

```ts
export function decodeTinkerToken(token: string): Config;
```

Decodes a `tnk_…` token (issued by Settings → API Keys → Generate key) into
a fully-resolved {@link Config}. The token packs the server URL, email, key
id and the raw Ed25519 seed; the PKCS#8 PEM is reconstructed from the seed
here, so the rest of the client is unchanged.

**Parameters:**

- `token` — The `tnk_`-prefixed token string.

**Throws:** If the token is malformed or truncated.


#### `encodeTinkerToken`

```ts
export function encodeTinkerToken(input: {
    apiUrl: string;
    email: string;
    keyId: string;
    seed: Buffer;
    x25519PrivateKey?: Buffer;
}): string;
```

Packs credentials into a `tnk_…` token — the inverse of
{@link decodeTinkerToken}, in the same format the server's Settings → API
Keys issues (`lib/apiKeyToken.ts`, plus `x` from
`lib/apiKeyTokenClient.ts`). Used by the CLI's browser login, where the CLI
generated the keys itself and so builds its own token.


#### `parseEnvFile`

```ts
export function parseEnvFile(file: string): Record<string, string>;
```

Parses a simple `KEY=value` env file (the `.tinker-cli.env` format): one
assignment per line, `#` comments, optional matching quotes stripped, and
`\n` escapes unescaped to real newlines (for inline PEM values). Missing or
unreadable files yield `{}` rather than throwing.

**Parameters:**

- `file` — Absolute or relative path to the env file.

**Returns:** A flat map of the parsed key/value pairs.

**Example:**

```ts
const vars = parseEnvFile('.tinker-cli.env')
vars.TINKER_EMAIL
```


#### `defaultConfigDir`

```ts
export function defaultConfigDir(homeDir: string = os.homedir()): string;
```

The per-user directory tinker-cli stores its config in: `~/.tinker-cli`
(and `%USERPROFILE%\.tinker-cli` on Windows — `os.homedir()` already
resolves per-OS, so no platform branching is needed here).

**Parameters:**

- `homeDir` — Override for the home directory (mainly for tests); defaults to `os.homedir()`.


#### `defaultConfigFile`

```ts
export function defaultConfigFile(homeDir: string = os.homedir()): string;
```

The default config file path: `<{@link defaultConfigDir}>/config.env`.

**Parameters:**

- `homeDir` — Override for the home directory (mainly for tests); defaults to `os.homedir()`.


#### `loadConfigFromEnv`

```ts
export function loadConfigFromEnv(opts?: {
    cwd?: string;
    envFile?: string;
    homeDir?: string;
}): Config;
```

Loads config from `TINKER_TOKEN` if set (the single packed credential from
Settings \u2192 API Keys), otherwise from the discrete `TINKER_API_URL` /
`TINKER_EMAIL` / `TINKER_KEY_ID` / `TINKER_PRIVATE_KEY` vars.

Sources are read from `process.env` (preferred), then the default per-user
config file (`~/.tinker-cli/config.env`, see {@link defaultConfigFile}),
then — for values still missing — a legacy `./.tinker-cli.env` file in the
current directory (the original per-directory location, kept as a
fallback so existing setups keep working). Pass `opts.envFile` to read
from an explicit path instead (skips both defaults and the legacy
fallback). Throws `TinkerConfigError` if anything required is missing or
the private key can't be resolved.

**Parameters:**

- `opts` — Optional overrides for the working directory, home directory, and/or an explicit env file path.

**Returns:** A fully-resolved {@link Config}.

**Throws:** If any required var is missing or the private key can't be read.

**Example:**

```ts
const cfg = loadConfigFromEnv()
const client = createClient(cfg)
```


#### `TreeNode` (interface)

```ts
export interface TreeNode {
    name: string;
    type: 'file' | 'folder';
    path: string;
    children?: TreeNode[];
    mtime?: number;
    size?: number;
}
```

A single file or folder entry in the vault tree.


#### `FileTreeResult` (interface)

```ts
export interface FileTreeResult {
    tree: TreeNode[];
    cachedAt: number;
    pinned: string[];
    ordering: Record<string, string[]>;
}
```

Response shape of `GET /api/files` (no `path` query).


#### `PinResponse` (interface)

```ts
export interface PinResponse {
    ok: boolean;
    pinned: string[];
}
```

Response shape of `PUT /api/order/pin`: the full pinned list after the change.


#### `FileContentResult` (interface)

```ts
export interface FileContentResult {
    path: string;
    content: string;
    mtime: number;
}
```

Response shape of `GET /api/files?path=`.


#### `CreateFileResult` (interface)

```ts
export interface CreateFileResult {
    ok: true;
    path: string;
    content: string;
}
```

Response shape of `POST /api/files` (new file created).


#### `UpdateFileResult` (interface)

```ts
export interface UpdateFileResult {
    ok: true;
    mtime: number;
}
```

Response shape of `PUT /api/files` (existing file updated).


#### `OkResult` (interface)

```ts
export interface OkResult {
    ok: true;
}
```

Generic success response with no extra payload.


#### `SearchMatch` (interface)

```ts
export interface SearchMatch {
    line: number;
    text: string;
}
```

One matching line from a search result.


#### `SearchResultItem` (interface)

```ts
export interface SearchResultItem {
    path: string;
    matches: SearchMatch[];
}
```

All matches within a single file.


#### `SearchResult` (interface)

```ts
export interface SearchResult {
    results: SearchResultItem[];
}
```

Response shape of `GET /api/search`.


#### `WriteResult` (interface)

```ts
export interface WriteResult {
    created: boolean;
    body: CreateFileResult | UpdateFileResult;
}
```

Outcome of {@link TinkerClient.write} — which HTTP verb was actually used.


#### `VaultDeviceWrapResult` (interface)

```ts
export interface VaultDeviceWrapResult {
    alg: string;
    pub: string;
    epk: string;
    iv: string;
    ct: string;
    label: string;
    kind: 'browser' | 'api-key' | 'server';
    keyId?: string;
    createdAt: string;
    lastSeenAt?: string;
}
```

One entry in `VaultResult['wraps']['devices']` — an X25519-wrapped copy of the Vault Key.


#### `VaultResult` (interface)

```ts
export interface VaultResult {
    version: number;
    rev: number;
    gen: number;
    kdf: {
        alg: string;
        m: number;
        t: number;
        p: number;
        salt: string;
    };
    kekSource: string;
    enrollment: {
        state: string;
    };
    wraps: {
        password: {
            alg: string;
            ct: string;
        };
        recovery?: {
            alg: string;
            ct: string;
        };
        devices: Record<string, VaultDeviceWrapResult>;
        server?: VaultDeviceWrapResult;
    };
    identity: {
        x25519Pub: string;
        wrappedPriv: {
            iv: string;
            ct: string;
        };
    };
    access?: 'zero-knowledge' | 'server-managed';
}
```

Response shape of `GET /api/vault`.


#### `VaultUnlockResult` (interface)

```ts
export interface VaultUnlockResult {
    vk: string;
    gen: number;
}
```

Response of `POST /api/vault/unlock` — the raw Vault Key of a server-managed vault.


#### `WhoamiResult` (interface)

```ts
export interface WhoamiResult {
    email: string;
    keyId: string;
    apiUrl: string;
    authenticated: true;
    serverVersion?: string;
}
```

Outcome of {@link TinkerClient.whoami}.


#### `TinkerClient` (interface)

```ts
export interface TinkerClient {
    readonly config: Config;
    listTree(): Promise<FileTreeResult>;
    read(path: string): Promise<FileContentResult>;
    write(path: string, content: string, opts?: {
        forceUpdate?: boolean;
    }): Promise<WriteResult>;
    writeWithMtime(path: string, content: string, mtime: number): Promise<UpdateFileResult>;
    remove(path: string): Promise<OkResult>;
    move(oldPath: string, newPath: string): Promise<OkResult>;
    setFolderOrder(folderPath: string, order: string[]): Promise<OkResult>;
    setPinned(path: string, pinned: boolean): Promise<PinResponse>;
    publish(path: string, title: string | undefined, content: string): Promise<OkResult>;
    unpublish(path: string): Promise<OkResult>;
    publishedPaths(): Promise<PublishedPathsResult>;
    blogConfig(): Promise<BlogConfigResult>;
    share(path: string, title: string, content: string): Promise<ShareTokenResult & {
        token: string;
    }>;
    unshare(path: string): Promise<OkResult>;
    shareToken(path: string): Promise<ShareTokenResult>;
    sharedPaths(): Promise<SharedPathsResult>;
    recycleList(): Promise<{
        entries: RecycleEntryResult[];
    }>;
    recycleRead(id: string): Promise<RecycleContentResult>;
    recycleRestore(id: string, conflict: 'rename' | 'fail'): Promise<{
        ok: true;
        restoredPath: string;
    }>;
    recyclePurge(id: string): Promise<OkResult>;
    recycleEmpty(): Promise<OkResult>;
    mkdir(path: string): Promise<OkResult>;
    rmdir(path: string): Promise<OkResult>;
    search(q: string): Promise<SearchResult>;
    getVault(): Promise<VaultResult>;
    unlockVault(): Promise<VaultUnlockResult>;
    whoami(): Promise<WhoamiResult>;
    revokeKey(keyId?: string): Promise<OkResult>;
}
```

Authenticated REST client bound to one vault (one {@link Config}). Every
method mints a fresh short-lived JWT assertion per call and throws
{@link TinkerApiError} on a non-2xx response.


#### `TinkerClient.listTree`

```ts
listTree(): Promise<FileTreeResult>
```

`GET /api/files` — the full vault tree, plus pin/ordering metadata.


#### `TinkerClient.read`

```ts
read(path: string): Promise<FileContentResult>
```

`GET /api/files?path=` — a single note's content and mtime.


#### `TinkerClient.write`

```ts
write(path: string, content: string, opts?: {
    forceUpdate?: boolean;
}): Promise<WriteResult>
```

Create-or-update a note. POSTs to create; on a 409 (already exists),
transparently retries as a PUT. Pass `{ forceUpdate: true }` to skip the
POST attempt and PUT directly (e.g. when you already know the file exists).


#### `TinkerClient.writeWithMtime`

```ts
writeWithMtime(path: string, content: string, mtime: number): Promise<UpdateFileResult>
```

`PUT /api/files` with an explicit `mtime` — used by sync to stamp files with a specific timestamp.


#### `TinkerClient.remove`

```ts
remove(path: string): Promise<OkResult>
```

`DELETE /api/files?path=` — moves the note to the recycle bin.


#### `TinkerClient.move`

```ts
move(oldPath: string, newPath: string): Promise<OkResult>
```

`POST /api/files/rename` — rename or move a note or folder. Fails with 409 if the destination exists (it never overwrites).


#### `TinkerClient.setFolderOrder`

```ts
setFolderOrder(folderPath: string, order: string[]): Promise<OkResult>
```

`PUT /api/order` — replace a folder's manual (sidebar) order. `folderPath`
is `''` for the vault root; `order` lists item names (not paths). Names left
out fall to the end, alphabetically, so pass the folder's full listing.


#### `TinkerClient.setPinned`

```ts
setPinned(path: string, pinned: boolean): Promise<PinResponse>
```

`PUT /api/order/pin` — pin or unpin a note or folder (by vault path).
Returns the vault's full pinned list after the change. Prefer `setPin` in
`pin.ts`, which checks the path exists first.


#### `TinkerClient.publish`

```ts
publish(path: string, title: string | undefined, content: string): Promise<OkResult>
```

`POST /api/blog/publish` — publish (or refresh) a note on the user's blog.
`content` is the note's **plaintext**: the server stores it as a public,
unencrypted copy and never reads the vault file. Prefer `publishNote` in
`blog.ts`, which reads and decrypts the note first.


#### `TinkerClient.unpublish`

```ts
unpublish(path: string): Promise<OkResult>
```

`POST /api/blog/unpublish` — remove a note's public copy and blog entry.


#### `TinkerClient.publishedPaths`

```ts
publishedPaths(): Promise<PublishedPathsResult>
```

`GET /api/blog/status` — the vault paths currently published.


#### `TinkerClient.blogConfig`

```ts
blogConfig(): Promise<BlogConfigResult>
```

`GET /api/blog/config` — the blog's URL slug and display name.


#### `TinkerClient.share`

```ts
share(path: string, title: string, content: string): Promise<ShareTokenResult & {
    token: string;
}>
```

`POST /api/share` — make (or keep) a note's share link and (re)write its
public copy. `content` is the **plaintext** the link serves (the server
never reads the vault file); the token is unchanged if the note was already
shared. Prefer `shareNote` in `share.ts`, which reads and decrypts the note.


#### `TinkerClient.unshare`

```ts
unshare(path: string): Promise<OkResult>
```

`DELETE /api/share?path=` — revoke a note's share link (fine if it has none).


#### `TinkerClient.shareToken`

```ts
shareToken(path: string): Promise<ShareTokenResult>
```

`GET /api/share?path=` — the note's share token, or `null`.


#### `TinkerClient.sharedPaths`

```ts
sharedPaths(): Promise<SharedPathsResult>
```

`GET /api/share/status` — the vault paths that have a share link.


#### `TinkerClient.recycleList`

```ts
recycleList(): Promise<{
    entries: RecycleEntryResult[];
}>
```

`GET /api/recycle` — the recycle bin, newest deletion first.


#### `TinkerClient.recycleRead`

```ts
recycleRead(id: string): Promise<RecycleContentResult>
```

`GET /api/recycle?id=` — a deleted note's raw content. Prefer `readDeleted` in `recycle.ts`, which decrypts it.


#### `TinkerClient.recycleRestore`

```ts
recycleRestore(id: string, conflict: 'rename' | 'fail'): Promise<{
    ok: true;
    restoredPath: string;
}>
```

`POST /api/recycle/restore` — put a deleted note back where it was. With
`conflict: 'rename'` (the app's choice) a taken path gets a
`name (restored N).md`; with `'fail'` it is a `409`.


#### `TinkerClient.recyclePurge`

```ts
recyclePurge(id: string): Promise<OkResult>
```

`DELETE /api/recycle?id=` — delete one note from the bin for good.


#### `TinkerClient.recycleEmpty`

```ts
recycleEmpty(): Promise<OkResult>
```

`DELETE /api/recycle?all=1` — empty the bin; every note in it is gone for good.


#### `TinkerClient.mkdir`

```ts
mkdir(path: string): Promise<OkResult>
```

`POST /api/folders` — create a folder.


#### `TinkerClient.rmdir`

```ts
rmdir(path: string): Promise<OkResult>
```

`DELETE /api/folders?path=` — delete an empty folder.


#### `TinkerClient.search`

```ts
search(q: string): Promise<SearchResult>
```

`GET /api/search?q=` — full-text + filename search across the vault.
Returns `409` for an encrypted vault (the server can't grep ciphertext);
`cmdSearch` falls back to a local search over decrypted content in that
case — see `cli/crypto.ts` and `tinker-note-cli.ts#cmdSearch`.


#### `TinkerClient.getVault`

```ts
getVault(): Promise<VaultResult>
```

`GET /api/vault` — the E2EE key-material record (salt, wrapped Vault
Key, this key's device wrap if one exists). Throws `TinkerApiError` with
`status: 404` for a plaintext vault (no `.vault.json` yet).


#### `TinkerClient.unlockVault`

```ts
unlockVault(): Promise<VaultUnlockResult>
```

`POST /api/vault/unlock` — asks the server to unlock a **server-managed**
vault and return its key. Fails with `403` for an end-to-end vault (the
server can't), `503` if the server has no server key.


#### `TinkerClient.whoami`

```ts
whoami(): Promise<WhoamiResult>
```

Verifies the configured credentials with a lightweight authenticated
request, and reports the server's version when it exposes one.


#### `TinkerClient.revokeKey`

```ts
revokeKey(keyId?: string): Promise<OkResult>
```

`DELETE /api/keys?id=` — revokes an API key of this account, by default
the one this client signs with. Takes effect on the server's next request;
for an encrypted vault it also removes the key's Vault Key wrap.


#### `createClient`

```ts
export function createClient(config: Config): TinkerClient;
```

Builds a {@link TinkerClient} bound to `config`. Pure factory — does no I/O
itself; every network call happens lazily when a client method is invoked.

**Parameters:**

- `config` — Resolved credentials, typically from {@link loadConfigFromEnv}.

**Returns:** An authenticated client scoped to the config's vault.

**Example:**

```ts
import { createClient, loadConfigFromEnv } from '@msareen/tinker-note-cli/api'
const client = createClient(loadConfigFromEnv())
const tree = await client.listTree()
```


#### `markSynced`

```ts
export function markSynced(localDir: string, remoteDir: string): void;
```

Records that a sync just finished, establishing the baseline the next run
uses to tell a one-sided edit from a genuine divergence.

Called even when files failed or conflicts were left unresolved: those show
up next time as mtimes that differ while neither side is past the baseline,
which the planner settles on content rather than on the timestamp.

**Parameters:**

- `localDir` — The synced directory.
- `remoteDir` — The vault scope it is bound to (`''` = whole vault).


#### `SyncAction` (interface)

```ts
export interface SyncAction {
    path: string;
    remotePath: string;
    absPath: string;
    kind: SyncKind;
    reason: 'new' | 'updated' | 'identical';
    localMtime?: number;
    remoteMtime?: number;
    localSize?: number;
    remoteSize?: number;
}
```

A single planned file transfer produced by {@link planSync}.


#### `SyncConflict` (interface)

```ts
export interface SyncConflict {
    path: string;
    remotePath: string;
    absPath: string;
    localMtime: number;
    remoteMtime: number;
    localSize: number;
    remoteSize: number;
}
```

A file that exists on both sides with different mtimes *and* different
content.

mtime alone cannot say which side is authoritative — it moves for reasons
that have nothing to do with editing (`cp -r`, `git checkout`, a backup
restore, a no-op save), and it is compared across two machines whose clocks
need not agree. So a genuine content divergence is never resolved by
guessing: it is reported and left for a human (or an agent that has read
both versions) to decide.


#### `SyncCodec` (interface)

```ts
export interface SyncCodec {
    decrypt(content: string, remotePath: string): Promise<string>;
    encrypt(plaintext: string, remotePath: string): Promise<string>;
}
```

Encrypt/decrypt hook for {@link planSync}/{@link applySync}, so this module
stays free of any dependency on `crypto.ts` or vault state — the caller
(`tinker-note-cli.ts`, which already owns the device credential and vault
lookup) supplies it. Every point where note content crosses the sync
boundary — the diff comparison, and the actual upload/download transfer —
goes through it, so a plaintext comparison is never made against fetched
ciphertext. `undefined` (no codec) leaves content untouched, matching a
plaintext vault or an older caller that hasn't been updated.


#### `SyncCodec.decrypt`

```ts
decrypt(content: string, remotePath: string): Promise<string>
```

Decrypts server content read from `remotePath`; a no-op for a plaintext vault's caller.


#### `SyncCodec.encrypt`

```ts
encrypt(plaintext: string, remotePath: string): Promise<string>
```

Encrypts local plaintext before it is sent to `remotePath`.


#### `SyncPlan` (interface)

```ts
export interface SyncPlan {
    localDir: string;
    remoteDir: string;
    actions: SyncAction[];
    conflicts: SyncConflict[];
    lastSyncAt?: number;
    unchanged: number;
    uploadCount: number;
    downloadCount: number;
    touchCount: number;
}
```

Full result of {@link planSync}: every action plus summary counts.


#### `planSync`

```ts
export async function planSync(client: TinkerClient, opts: {
    localDir: string;
    remoteDir?: string;
    codec?: SyncCodec;
}): Promise<SyncPlan>;
```

Computes what a sync between `opts.localDir` and the vault (optionally
scoped to `opts.remoteDir`) would do, without touching any files. Resolves
the remote scope from an explicit `opts.remoteDir`, else the tracked scope
in `<localDir>/.sync-track`, else the whole vault — and persists that
resolution back to `.sync-track` (matching the CLI's existing behavior of
remembering scope on every run, not just dry runs).

**Parameters:**

- `client` — An authenticated {@link TinkerClient}.
- `opts` — `localDir` to sync from/to, an optional `remoteDir` scope, and
an optional {@link SyncCodec} to decrypt fetched remote content before it
is compared against (plaintext) local content — required for a correct
diff against an encrypted vault; omit for a plaintext vault.

**Returns:** The {@link SyncPlan} describing what would change.

**Example:**

```ts
const plan = await planSync(client, { localDir: './notes' })
console.log(plan.uploadCount, plan.downloadCount)
```


#### `SyncFailure` (interface)

```ts
export interface SyncFailure {
    path: string;
    kind: SyncKind;
    error: string;
}
```

One action that could not be applied, with the reason.


#### `SyncOutcome` (interface)

```ts
export interface SyncOutcome {
    downloaded: number;
    uploaded: number;
    touched: number;
    failed: SyncFailure[];
}
```

Outcome of {@link applySync}: what actually transferred, and what didn't.


#### `applySync`

```ts
export async function applySync(client: TinkerClient, actions: SyncAction[], codec?: SyncCodec): Promise<SyncOutcome>;
```

Applies a set of sync actions (typically from `(await planSync(...)).actions`)
— uploads/downloads each file and stamps its mtime to match the winning side.

A file that fails does not abort the run: the remaining actions are still
attempted and the failure is collected. Otherwise one bad file strands every
file after it in the batch, with no record of what did or didn't transfer.
The returned counts are what actually succeeded, not what was planned.

**Parameters:**

- `client` — An authenticated {@link TinkerClient}.
- `actions` — The actions to apply, from a {@link SyncPlan}.

**Returns:** Counts of files actually transferred, plus any {@link SyncFailure}s.

**Example:**

```ts
const plan = await planSync(client, { localDir: './notes' })
const { downloaded, uploaded, failed } = await applySync(client, plan.actions)
```


#### `resolveConflicts`

```ts
export function resolveConflicts(conflicts: SyncConflict[], choose: (c: SyncConflict) => 'local' | 'server' | 'skip'): SyncAction[];
```

Turns resolved {@link SyncConflict}s into ordinary {@link SyncAction}s.

Kept separate from {@link planSync} on purpose: a conflict only becomes an
action once something has actually decided it — a person at the prompt, or
an explicit `--prefer`. Nothing here infers a winner.

**Parameters:**

- `conflicts` — The conflicts to resolve.
- `choose` — Returns the winning side per conflict, or `'skip'` to leave it.


---

## tinker-note-cli.ts

#### `cmdLs`

```ts
async function cmdLs(args: string[]);
```

`ls`/`tree` command — lists the vault tree, optionally filtered to a path.


#### `cmdCat`

```ts
async function cmdCat(args: string[]);
```

`cat`/`read` command — prints a note's raw content to stdout.


#### `cmdWrite`

```ts
async function cmdWrite(args: string[]);
```

`write` command — creates or updates a note. Content comes from
`--content`, `--from-file`, or stdin (in that priority order); `--update`
forces a PUT instead of the default create-then-fallback-to-update.


#### `cmdPublish`

```ts
async function cmdPublish(args: string[]);
```

`publish` command — publishes a note on the user's blog: reads and decrypts
it here, asks for confirmation (it becomes public and unencrypted), then
sends the plaintext. Same code as the MCP `publish_note` tool.


#### `cmdUnpublish`

```ts
async function cmdUnpublish(args: string[]);
```

`unpublish` command — takes a note off the user's blog. Same code as the MCP
`unpublish_note` tool.


#### `cmdPublished`

```ts
async function cmdPublished();
```

`published` command — lists published notes with their public URLs. Same
code as the MCP `list_published` tool.


#### `cmdShare`

```ts
async function cmdShare(args: string[]);
```

`share` command — makes or refreshes a note's share link: reads and decrypts
it here, asks for confirmation (the page is public and unencrypted), then
sends the plaintext. Same code as the MCP `share_note` tool.


#### `cmdUnshare`

```ts
async function cmdUnshare(args: string[]);
```

`unshare` command — revokes a note's share link. Same code as the MCP
`unshare_note` tool.


#### `cmdShared`

```ts
async function cmdShared();
```

`shared` command — lists notes with a share link. Same code as the MCP
`list_shared` tool.


#### `cmdTrash`

```ts
async function cmdTrash(args: string[]);
```

`trash` command — the recycle bin: `ls`, `show`, `restore`, `rm`, `empty`.
Same code as the MCP `list_deleted`, `read_deleted`, `restore_deleted`,
`purge_deleted` and `empty_recycle_bin` tools. `rm` and `empty` can't be
undone, so they ask first (or need `--yes`).


#### `cmdRm`

```ts
async function cmdRm(args: string[]);
```

`rm` command — deletes a note (moves it to the recycle bin server-side).


#### `cmdMv`

```ts
async function cmdMv(args: string[]);
```

`mv` command — renames or moves a note or folder.


#### `cmdReorder`

```ts
async function cmdReorder(args: string[]);
```

`reorder` command — moves a note or folder within its folder's manual
(sidebar) order and prints the folder's new order.


#### `cmdPin`

```ts
async function cmdPin(args: string[], pinned: boolean);
```

`pin` / `unpin` commands — pin or unpin a note or folder and print the
pinned list.


#### `cmdPinned`

```ts
async function cmdPinned();
```

`pinned` command — lists pinned notes and folders, in pin order.


#### `cmdMkdir`

```ts
async function cmdMkdir(args: string[]);
```

`mkdir` command — creates a folder.


#### `cmdRmdir`

```ts
async function cmdRmdir(args: string[]);
```

`rmdir` command — deletes an empty folder.


#### `cmdSearch`

```ts
async function cmdSearch(args: string[]);
```

`search` command — full-text + filename search across the vault, printing
matching paths and lines.


#### `cmdSync`

```ts
async function cmdSync(args: string[]);
```

`sync` command — two-way sync between a local directory and the vault (or a
subfolder of it).

Files new on one side transfer automatically. Files that exist on both sides
with different content are **never** resolved automatically: they are listed
with both sizes and both timestamps and left for an explicit decision, at
the prompt or via `--prefer`. `--yes` approves the safe transfers only — it
is not a licence to overwrite a diverged note.


#### `cmdWhoami`

```ts
async function cmdWhoami();
```

`whoami` command — verifies auth and prints the configured account.


#### `cmdLogout`

```ts
async function cmdLogout(args: string[]);
```

`logout` command — revokes the saved API key on the server, then removes it
from `~/.tinker-cli/config.env` (or `--file <path>`). The file is deleted if
nothing else is in it. `--keep-key` skips the server step (e.g. the same key
is in use on another machine).

If the server can't be reached the local copy is **kept**, so the user can
retry; forgetting it anyway would leave a working key behind that this
machine can no longer revoke.


#### `cmdAuth`

```ts
async function cmdAuth(args: string[]);
```

`auth`/`login`/`init` command. By default signs in through the browser
(`cli/login.ts`): the CLI generates its own keys, the signed-in browser
approves them at `<server>/cli-auth`, and the CLI writes the token it built
to `~/.tinker-cli/config.env` (mode 600), or `--file <path>`. `--paste`
keeps the old flow of pasting a `tnk_…` key.


#### `cmdSkill`

```ts
async function cmdSkill(args: string[]);
```

`skill install`/`skill print` command — installs the bundled agent skill
(teaches an LLM how to use this CLI) into Claude Code's and/or Codex's
skill directory, or prints its content to stdout.


#### `cmdMcp`

```ts
async function cmdMcp(args: string[] = []);
```

`mcp` command — runs the MCP server on stdio. The server lives in its own
bundle (`dist/tinker-mcp.js`; `mcp/server.ts` from source), imported by a
computed path so the bundler leaves it out of this file and ordinary
commands never load the MCP SDK.


#### `cmdInstall`

```ts
async function cmdInstall(args: string[]);
```

`install` command — registers `tinkernote mcp` and installs the skill for
the chosen agents. Offers `auth` first when no API key is configured.


#### `cmdUninstall`

```ts
async function cmdUninstall(args: string[]);
```

`uninstall` command — removes what `install` added.


#### `main`

```ts
async function main();
```

CLI entry point — dispatches `process.argv` to the matching `cmd*` handler.


