# Covers: components/Editor/{Toolbar,WysiwygToolbar,WysiwygPane,EditorPane,ResizableImage,AudioBlock,
#   MermaidCodeBlock,EditorAiDock}.tsx, lib/editorMarkdown.ts (resolveMediaRefs/restoreMediaRefs),
#   lib/imageSizePresets.ts, lib/markdown.ts, hooks/useMediaUpload.ts, app/api/media/ (+ upload/, list/),
#   lib/photoNote.ts, components/media/{MediaManager,MediaCard}.tsx, components/settings/{SettingsPaneContent,
#   ActivityModal,ApiKeysModal}.tsx, lib/audit.ts, app/api/audit/, app/api/keys/, lib/apiAuth.ts,
#   components/layout/{Breadcrumb,HelpModal}.tsx, app/api/blog/{config,publish,unpublish}/, app/api/share/,
#   app/share-target/route.ts, app/api/admin/users/, proxy.ts, app/page.tsx, app/blog/page.tsx,
#   components/ui/{OfflineIndicator,ConflictDialog}.tsx, next.config.js (PWA)
#
# ACCOUNT: the PLAIN ACCOUNT (see 10-general-notes-and-files.feature header) unless a scenario says otherwise.
# <vault> = ORGANIZER_DIR/<user dir>/. Desktop viewport 1280x800.
#
# LOCATORS (verified in source):
#   header buttons ...... titles "Toggle sidebar (Ctrl+\)", "Save (Ctrl+S)", "Discover" (link), "My Blog" (link),
#                         "Search (Ctrl+P)", "Settings", "Help & shortcuts"
#   Code-mode toolbar ... button titles "Bold (Ctrl+B)", "Italic (Ctrl+I)", "Heading 1".."Heading 3",
#                         "Link (Ctrl+K)" (native prompt "URL:"), "Inline code", "Code block", "Table",
#                         "Task list item", "Horizontal rule"; with no selection it inserts the word "text"
#   View-mode toolbar ... titles "Undo (Ctrl+Z)", "Redo (Ctrl+Y)", "Bold (Ctrl+B)", "Strikethrough", "Task list", ...
#   Settings pane ....... selects "Theme" (System/Light/Dark/Obsidian/Sepia/High Contrast) and "Font size"
#                         (12px/14px/16px/18px); checkbox "Spell check"; buttons "Configure Blog", "Manage Media",
#                         "Open Recycle Bin", "Recent changes", "Manage API Keys", "Sign out". At 1280px the pane can
#                         be off-screen: scroll it into view.
#   localStorage keys ... "theme", "fontSize", "spellCheckEnabled", "viewMode"
#   resize handle ....... [data-resize-handle] inside the image wrapper (opacity 0 until hover)

@ui @general
Feature: Editor features, media, settings, activity, publishing, API keys and access control

  Background:
    Given I am signed in at "/editor" as the plain account
    And a note "doc.md" exists and is open

  # ---------- editor ----------

  Scenario Outline: Markdown toolbar formatting in Code mode
    Given I chose "code" in the "Note actions" menu
    When I select the word "text" in .cm-content and click the toolbar button titled "<title>"
    Then the source contains "<result>"

    Examples:
      | title           | result   |
      | Bold (Ctrl+B)   | **text** |
      | Italic (Ctrl+I) | *text*   |
      | Inline code     | `text`   |

  Scenario: Link button prompts for a URL in Code mode
    Given Code mode and the word "text" is selected
    When I click "Link (Ctrl+K)" and accept the prompt "URL:" with "https://example.com"
    Then the source contains "[text](https://example.com)"

  @plain-only
  Scenario: GFM features render in View mode
    Given Code mode
    When I type a 2-column table, "- [ ] task" and "~~strike~~", press Ctrl+S and choose "view"
    Then .ProseMirror contains a table, an unchecked checkbox and an <s> element

  @plain-only
  Scenario: Ticking a task list checkbox persists
    Given "doc.md" contains "- [ ] task" and is in View mode
    When I tick the checkbox and press Ctrl+S
    Then "<vault>/doc.md" contains "- [x] task"

  Scenario: Syntax-highlighted code blocks
    When I add a fenced block with language "ts" containing "const x = 1" and switch to View
    Then the code block contains highlighted token spans

  Scenario: Mermaid diagram renders
    When I add a "mermaid" fenced block "graph TD; A-->B" and switch to View
    Then an <svg> diagram is shown

  Scenario: Undo and redo in View mode
    When I type "abc", click "Undo (Ctrl+Z)", then click "Redo (Ctrl+Y)"
    Then the text "abc" is present

  @manual
  Scenario: Large note stays responsive
    Given a 1 MB note
    When I scroll and type
    Then input latency stays acceptable

  Scenario: Help modal lists shortcuts
    When I click the header button titled "Help & shortcuts"
    Then a dialog "Keyboard Shortcuts & Features" lists "Ctrl + S", "Ctrl + P", "Ctrl + Shift + F", "Ctrl + \" and "Escape"
    And it says notes are auto-saved "30 seconds after your last keystroke, and every 60 seconds if unsaved"

  Scenario: AI assistant dock opens
    When I click the button titled "AI Assistant"
    Then a prompt box with placeholder "Enter your prompt…" appears
    # Do NOT submit in CI: it calls Gemini (GEMINI_* env) and costs money

  # ---------- media ----------

  @smoke
  Scenario: Upload an image by drag-and-drop
    When I drop "shot.png" onto the editor area
    Then an overlay "Drop files to import (.md/.txt) or upload media" shows during the drag
    And after the drop the source contains "![shot.png](media://<uuid>.png)"
    And "<vault>/.media/<uuid>.png" exists and "<vault>/.media.json" lists it

  Scenario: Paste an image from the clipboard
    When I paste an image into the editor
    Then it is uploaded via POST "/api/media/upload" (200) and a "media://" reference is inserted

  Scenario: Resize an image stores a pixel width
    Given "doc.md" embeds an uploaded image and is in View mode
    When I hover the image and drag its [data-resize-handle] to make it 300 px wide, then press Ctrl+S
    Then "<vault>/doc.md" contains "|w:300](media://"
    And the rendered <img> has width="300"
    # Minimum width is 50 px

  Scenario Outline: Legacy size presets migrate to pixel widths
    Given "doc.md" on disk contains "![a|<preset>](media://<uuid>.png)" for an uploaded image
    When I open it in View mode
    Then the <img> has width="<px>"
    When I resize it by any amount and save
    Then the file contains "![a|w:" and no longer contains "|<preset>]"

    Examples:
      | preset | px  |
      | small  | 200 |
      | medium | 500 |
      | large  | 800 |

  Scenario: Audio and video embeds
    When I drop an MP3 and an MP4 onto the editor
    Then an <audio controls> and a <video controls> element render

  Scenario: Media manager lists and deletes uploads
    When I open Settings and click "Manage Media"
    Then a panel "Media" lists the uploaded files, each with buttons titled "Copy markdown link" and "Delete media"
    When I click "Delete media" and accept the confirm 'Delete "shot.png"? This cannot be undone.'
    Then the file is gone from "<vault>/.media/"

  Scenario: Unsupported file types are rejected on drop
    When I drop "tool.exe" onto the editor
    Then a toast reads "Only .md, .txt, image, audio, or video files are supported"

  @api
  Scenario: Upload API validation
    When I POST "/api/media/upload" multipart with field "file" = "tool.exe" (type application/octet-stream)
    Then the response is 400 with error "Only image, audio, and video files are allowed"
    When I POST it without a "file" field
    Then the response is 400 with error "Missing or invalid file field"
    # Files over 100 MB return 413 "File exceeds 100 MB limit"

  @plain-only
  Scenario: HEIC photos are stored as JPEG on a plain vault
    When I upload "photo.heic"
    Then the stored file is "<vault>/.media/<uuid>.jpg" and its .media.json type is "image/jpeg"

  Scenario: Dropping a .md or .txt file imports it as a note
    When I drop a file "import.md" with body "Imported" onto the editor
    Then a note with body "Imported" is created, opened and placed first in the tree
    # Today it is named "importmd.md": the name is slugified from the FILE NAME with the dot stripped
    # (useAppShellCore.handleDrop -> getFilenameFromContent(file.name)); suspicious, see report
    And dropping the same file again creates "importmd-2.md"

  @pending
  Scenario: Share target opens the created note
    # Pending: app/share-target/route.ts redirects to "/editor/<path>", which 404s since per-note URLs were removed
    When the OS share sheet POSTs an image as field "files" to "/share-target"
    Then I land on "/editor" with "photos/photo-<stamp>.md" open

  Scenario: Share target rejects non-audio, non-image payloads
    When I POST multipart to "/share-target" with a text/plain file in field "files"
    Then the response is 303 to "/editor?shareError=unsupported-type"
    And on load a toast reads "Only audio and images can be shared into Tinker Note."

  # ---------- settings ----------

  Scenario: Theme switch persists on this device
    When I open Settings and choose "Dark" in the "Theme" select
    Then <html> has class "dark" and localStorage "theme" is "dark"
    When I reload
    Then <html> still has class "dark"

  Scenario: Font size persists on this device
    When I choose "18px" in the "Font size" select
    Then localStorage "fontSize" is "18" and the editor text is 18px after a reload

  Scenario: Settings are device-local
    Given I set theme "Sepia" in browser A
    Then a second browser context for the same account still uses theme "System"
    And no "/api/" request was sent when the theme changed

  Scenario: Sign out
    When I open Settings and click "Sign out"
    Then I land on "/login"
    When I navigate to "/editor"
    Then I am redirected to "/login?callbackUrl=%2Feditor"

  # ---------- activity log (Settings > "Recent changes"; .audit.json) ----------

  Scenario: Recent changes shows my edits, paths only
    When I create a New Note, type "Audit me", press Ctrl+S, then delete it from the "Note actions" menu
    And I open Settings and click "Recent changes"
    Then a dialog "Activity" starts with the text "Changes to your vault over the last 15 days."
    And under "Today" it lists "Created", "Edited", "Renamed" and "Deleted" rows with the note paths
    And no row contains "Audit me"

  Scenario: Repeated saves coalesce into one entry
    Given "doc.md" is open
    When I type and press Ctrl+S three times within 5 minutes
    Then "Recent changes" shows ONE "Edited" row for "doc.md" marked "×<n>" with n >= 3
    And GET "/api/audit" returns that entry with "count" >= 3 and a "firstTs" earlier than "ts"
    # n can exceed 3 because the 30 s sync loop may also PUT; any other action in between starts a new entry

  @api
  Scenario: Audit API shape, limit and content-free entries
    When I GET "/api/audit?limit=2"
    Then the response is 200 with at most 2 "entries" (newest first) and "retentionDays":15
    And every entry has only ts, action, path, toPath?, via, keyId?, keyLabel?, count?, firstTs?
    And no entry value contains note text

  @api
  Scenario: Entries older than the retention window are dropped on the next read
    Given "<vault>/.audit.json" contains an entry with ts 20 days ago
    When I GET "/api/audit"
    Then that entry is absent from the response and from ".audit.json" on disk
    # AUDIT_RETENTION_DAYS (default 15) changes the window; restart the server to apply

  @cli
  Scenario: Changes made with an API key are attributed to it and filterable
    Given an API key labelled "audit-cli"
    When I run "tinkernote write via-key.md --content hi"
    Then GET "/api/audit" has an entry {"action":"create","path":"via-key.md","via":"api-key","keyLabel":"audit-cli"}
    And "Recent changes" shows filter buttons "All", "Web", "API key"
    When I click "API key"
    Then only that entry's rows are listed, labelled "audit-cli"
    # The filter row is only rendered when at least one api-key entry exists

  # ---------- publishing (plain vault) ----------

  Scenario: Publish to the blog from the ⋯ menu
    Given my blog slug is "<slug>" (Settings > "Configure Blog" > "Blog URL name")
    When I choose "Publish" in the "Note actions" menu and accept the confirm starting "Publish this note?"
    Then the title shows an icon titled "Published to blog"
    And "/blog/<slug>/doc" renders the note without signing in
    And "/discover" lists it

  Scenario: Unpublish
    Given "doc.md" is published
    When I choose "Unpublish" in the "Note actions" menu
    Then "/blog/<slug>/doc" returns 404

  @pending
  Scenario: Publish and Share link from the sidebar context menu
    # Pending: ContextMenu.handlePublish/handleShareLink POST without "content"; the routes require it (400),
    # so the toasts are "Failed to publish" / "Failed to create share link"
    When I right-click "doc.md" and choose "Publish"
    Then a toast reads "Published to blog"

  Scenario: Blog config validates the slug
    When I open Settings > "Configure Blog", set "Blog URL name" to "my-notes-blog" and click "Save"
    Then "/blog/my-notes-blog" loads
    When I set it to "A!" and click "Save"
    Then the error "Blog URL name must be 3–40 lowercase letters, numbers, or hyphens (no spaces)" is shown

  Scenario: Share an unlisted link
    When I choose "Share link" in the "Note actions" menu and accept the confirm starting "Create a share link?"
    Then a dialog "Share link" shows a read-only URL "<origin>/share/<token>" and a "Copy" button
    And that URL renders the note in a signed-out context
    And the note is not listed on "/blog/<slug>"

  Scenario: Revoke a share
    Given "doc.md" is shared
    When I choose "Unshare" in the "Note actions" menu
    Then "/share/<token>" returns 404

  # ---------- API keys (Settings > "Manage API Keys") ----------

  Scenario: Create an API key; the token is shown once
    When I open "Manage API Keys", type "my-laptop-cli" into the "Label (e.g. my-laptop-cli)" box, pick "30 days" and click "Generate key"
    Then the dialog says the key "will not be shown again" and shows a token starting "tnk_"
    And clicking "Copy" changes its label to "Copied"
    When I click "Done"
    Then the token is no longer visible and "Existing keys" lists "my-laptop-cli" with "expires"
    And "ORGANIZER_DIR/.api-keys.json" holds the public key only (no "tnk_" string, no private key)

  Scenario: Generating a key requires a label
    When I click "Generate key" with an empty label
    Then the error "Label is required" is shown

  @cli
  Scenario: Revoke an API key
    Given the CLI is configured with the "my-laptop-cli" token
    When I click the button titled "Revoke key" and accept "Revoke this key? Any CLI using it will stop working immediately."
    Then the key shows "revoked"
    And "tinkernote ls" fails and the server answered 401 {"error":"Invalid API key"}

  @cli @plain-only
  Scenario: CLI round trip on a plain vault
    When I run "tinkernote write cli.md --content hello" then "tinkernote cat cli.md"
    Then the output ends with "hello" (after the injected frontmatter)
    And "tinkernote ls" lists "cli.md"
    And "tinkernote mv cli.md moved.md" and "tinkernote rm moved.md" succeed and "moved.md" lands in the recycle bin

  @cli
  Scenario: CLI sync detects a conflict and never overwrites
    Given "<dir>/doc.md" and the vault's "doc.md" both changed with different bytes since the last sync
    When I run "tinkernote sync <dir> --dry-run"
    Then "doc.md" is listed as a conflict and neither copy changes

  # ---------- access control and public routes ----------

  @api
  Scenario Outline: Unauthenticated access
    Given a signed-out request context
    When I <method> "<path>"
    Then the result is <result>

    Examples:
      | method | path                    | result                                           |
      | GET    | /api/files              | 401 {"error":"Unauthorized"}                     |
      | GET    | /api/version            | 401                                              |
      | GET    | /editor                 | redirect to /login?callbackUrl=%2Feditor         |
      | GET    | /                       | redirect to /discover                            |
      | GET    | /blog                   | redirect to /discover                            |
      | GET    | /discover               | 200                                              |
      | GET    | /api/blog               | 200 (public)                                     |
      | POST   | /api/blog/publish       | 401                                              |
      | GET    | /register               | 200                                              |
      | GET    | /login                  | 200                                              |

  Scenario: Signed-in root goes to the editor
    When I open "/"
    Then I am redirected to "/editor"

  @api
  Scenario: A bad bearer assertion is rejected at the route
    When I GET "/api/files" with header "Authorization: Bearer not-a-jwt"
    Then the response is 401 {"error":"Invalid API key"}

  # ---------- admin / signup ----------

  @manual
  Scenario: New Google user is pending until approved
    Given a Google account not yet approved in ".users.json" signs in
    Then they see "Pending approval"
    When the admin (ADMIN_EMAIL) approves them
    Then they can open "/editor"

  @api
  Scenario: Admin API is limited to ADMIN_EMAIL
    Given the server's ADMIN_EMAIL is not the plain account
    When I GET "/api/admin/users"
    Then the response is 403 {"error":"Forbidden"}

  # ---------- PWA / offline (service worker only in a production build: bun run build && bun run start) ----------

  @manual
  Scenario: App shell loads offline after first visit
    Given a production build visited once online
    When I go offline and reload
    Then the shell loads and notes in the local cache open

  Scenario: Offline indicator
    # The header dot's title is "Synced <time>" / "Offline — cached <time>" / "No cache available";
    # clicking it opens a popover with "Online"/"Offline", "Pending writes: <n>" and a "Sync now" button.
    # Status only changes when a sync runs (every 30 s, on the "online" event, or via "Sync now").
    Given the first sync has finished
    When the browser context goes offline and I open the indicator popover and click "Sync now"
    Then the popover reads "Offline" and the dot's title starts with "Offline — cached"
    When the context goes back online and I click "Sync now"
    Then the popover reads "Online" and the title starts with "Synced"

  Scenario: Offline structural changes replay in order
    Given the browser context is offline
    When I create folder "off", a note in it, then rename the note via the title
    Then the indicator shows a pending-writes count
    When the context goes online and I click "Sync now"
    Then "<vault>/off/" contains the renamed note and the pending count is gone

  @two-clients
  Scenario: Conflicting edits show a choice dialog
    Given browsers A and B both have "doc.md" open
    When A saves "from A" and then B saves a longer, different body before refreshing
    Then B shows a dialog "Edit conflict detected" with "Server version", "Your version", "Take server's" and "Keep mine"
