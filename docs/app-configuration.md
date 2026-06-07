# App Configuration

Tinker Note stores all application state in hidden JSON files alongside the user's notes. No database is used — the filesystem is the source of truth. This document covers every configuration file the app reads and writes.

---

## Organizer Directory Layout

```text
ORGANIZER_DIR/
  .users.json              ← global user registry
  <user-vault>/                 ← one folder per user (folderName in .users.json)
    .blog.json             ← blog entry index + blog name/display name
    .app-state.json        ← cross-device app state (recents, sidebar order, pins)
    .media.json            ← media library index
    .shares.json           ← share-link token registry
    .media/                ← uploaded media files (UUID-named)
    .recycle/              ← soft-deleted notes
      .recycle.json        ← recycle bin index
    .modified/             ← raw files from Web Share Target / Telegram (post-processed)
    .raw/                  ← raw files from Web Share Target / Telegram (pre-processed)
```

Hidden files and folders (`.` prefix) are excluded from the note file tree, search, and folder operations.

---

## `.users.json` — Global User Registry

**Location:** `ORGANIZER_DIR/.users.json`

Maps user identities to vault folders and controls access. Managed by the admin panel (Settings → User Management) or manually.

```json
[
  {
    "email": "alice@gmail.com",
    "folderName": "alice",
    "displayName": "Alice",
    "name": "Alice Smith",
    "approval": "approved",
    "blogSlug": "alice",
    "telegramId": "123456789",
    "telegramFirstName": "Alice",
    "registeredAt": "2026-03-01T10:00:00.000Z"
  }
]
```

### Fields

| Field | Required | Description |
|-------|----------|-------------|
| `email` | Yes | Google account email — used for OAuth login mapping |
| `folderName` | Yes | Subdirectory inside `ORGANIZER_DIR` where this user's files live |
| `approval` | Yes | `"approved"` to allow login; `"pending"` blocks access |
| `blogSlug` | No | URL path segment for the user's public blog (`/blog/<blogSlug>`); must stay in sync with `blogName` in the user's `.blog.json` |
| `displayName` | No | Short display name shown in the UI |
| `name` | No | Full name (populated from Google profile on signup) |
| `telegramId` | No | Telegram user ID — used by the Telegram bot integration |
| `telegramFirstName` | No | Telegram first name |
| `registeredAt` | No | ISO timestamp of when the user entry was created |

### How login works

1. User signs in via Google OAuth.
2. The app looks up their email in `.users.json`.
3. If found and `approval === "approved"`, access is granted and files are resolved under `ORGANIZER_DIR/<folderName>/`.
4. If not found or `approval !== "approved"`, the user is redirected to the pending/denied screen.

### Manual setup

To add a user before they first log in:

1. Add an entry to `.users.json` with `email`, `folderName`, and `"approval": "approved"`.
2. Create the matching folder: `mkdir -p ORGANIZER_DIR/<folderName>`.

In `AUTH_DISABLED=true` mode this is handled automatically with a `local@localhost` user.

---

## `.blog.json` — Blog Entry Index

**Location:** `<user-vault>/.blog.json`

Tracks which notes are published to the user's public blog and stores the blog's identity.

```json
{
  "blogName": "alice",
  "blogDisplayName": "Alice's Notes",
  "entries": [
    {
      "page_path": "Projects/Launch.md",
      "title": "Launch Notes",
      "published_date": "2026-04-01T10:00:00.000Z"
    }
  ]
}
```

### Fields

| Field | Description |
|-------|-------------|
| `blogName` | URL slug for the blog (`/blog/<blogName>`); lowercase letters, numbers, hyphens only; 3–40 chars; must be unique across all users; mirrors `blogSlug` in `.users.json` — both must stay in sync |
| `blogDisplayName` | Human-readable blog title shown in the UI and on `/discover`; if absent, `blogName` is formatted as a title (hyphens → spaces, title-cased) |
| `entries[].page_path` | Vault-relative path to the source `.md` file |
| `entries[].title` | Title shown in the blog listing |
| `entries[].published_date` | ISO timestamp of when the note was published |

### Configuring via the UI

Settings → Blog → **Configure Blog** opens a modal where users can set `blogName` and `blogDisplayName`. The `PUT /api/blog/config` endpoint validates format, checks uniqueness across all users, and updates both `.blog.json` and `.users.json` atomically.

If `blogName` is missing when the config is first fetched, the app auto-generates a random 8-character slug (temporary behaviour — once all users have set a slug via the modal, this fallback can be removed).

---

## `.app-state.json` — Cross-Device App State

**Location:** `<user-vault>/.app-state.json`

Synced application state that persists across devices and browser sessions. Written server-side so it travels with the vault (e.g. via Syncthing).

```json
{
  "recents": [
    "Work.md",
    "Projects/Roadmap.md"
  ],
  "ordering": {
    "userRoot": ["Work.md", "Projects"],
    "Projects": ["Roadmap.md"],
    "__pinned__": ["Projects/Roadmap.md"]
  }
}
```

### Fields

| Field | Description |
|-------|-------------|
| `recents` | Ordered list of recently opened file paths (most recent first) |
| `ordering` | Sidebar tree order; keys are folder paths (`"userRoot"` for the vault root), values are ordered arrays of child names |
| `ordering.__pinned__` | Array of paths pinned to the top of the sidebar |

---

## `.media.json` — Media Library Index

**Location:** `<user-vault>/.media.json`

Registry of all uploaded media files. Actual files live in `<user-vault>/.media/` with UUID-based names.

```json
{
  "version": 1,
  "entries": [
    {
      "id": "6e73b940-a0c2-45e1-b1cc-2a5fa60b08c5",
      "name": "photo.jpg",
      "filename": "6e73b940-a0c2-45e1-b1cc-2a5fa60b08c5-photo.jpg",
      "type": "image/jpeg",
      "size": 129691,
      "uploadedAt": "2026-04-11T16:17:22.000Z"
    }
  ]
}
```

### Fields

| Field | Description |
|-------|-------------|
| `version` | Schema version (currently `1`) |
| `entries[].id` | UUID assigned on upload |
| `entries[].name` | Original filename |
| `entries[].filename` | Stored filename on disk (`<uuid>-<originalname>`) |
| `entries[].type` | MIME type |
| `entries[].size` | File size in bytes |
| `entries[].uploadedAt` | ISO upload timestamp |

Media is referenced in markdown as `media://uuid.ext` (e.g. `![alt](media://uuid.jpg)`). The editor resolves these to `/api/media?path=<filename>` before rendering.

---

## `.shares.json` — Share-Link Token Registry

**Location:** `<user-vault>/.shares.json`

Tracks active share tokens for publicly accessible note links (`/share/<token>`).

```json
{
  "shares": [
    {
      "token": "ea65a9d9-13b9-43cf-ae1c-ddb0ede52930",
      "filePath": "Projects/Roadmap.md",
      "title": "Roadmap",
      "createdAt": "2026-04-13T12:47:00.000Z"
    }
  ]
}
```

### Fields

| Field | Description |
|-------|-------------|
| `token` | UUID used as the URL token (`/share/<token>`) |
| `filePath` | Vault-relative path to the shared note |
| `title` | Note title at the time of sharing |
| `createdAt` | ISO timestamp of when the share link was created |

Share links have no expiry by default. Revoke via the note ⋯ menu or the share panel.

---

## Data Directories

### `.media/`

Stores the actual uploaded media files. Each file is named `<uuid>-<originalname>` matching the `filename` field in `.media.json`. Managed entirely through the API — do not rename or move files here manually.

### `.recycle/`

Soft-deleted notes moved here instead of being permanently deleted. Contains:
- `.recycle.json` — index of deleted files (original path, deletion timestamp, UUID-suffixed stored name)
- `<original-name>__<uuid>.md` — the deleted note content

Restore or permanently delete via the Recycle Bin modal in the editor.

### `.modified/` and `.raw/`

Temporary directories used by the Web Share Target and Telegram bot integration when processing shared audio, images, or files. Files here are transient — they are processed into `.media/` and the source note, then left as an audit trail. Safe to clear manually if disk space is a concern.

---

## Legacy Files

| File | Status | Action |
|------|--------|--------|
| `<user-vault>/.order.json` | Superseded by `.app-state.json` | Run `bun run migrate-schema` to merge into `.app-state.json`; the script removes the old file after writing a backup |
| `ORGANIZER_DIR/.users.json.bak-*` | Auto-backups from the migration script | Safe to delete once the migration is verified |
