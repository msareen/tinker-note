# Covers: components/Editor/{Toolbar,WysiwygToolbar,WysiwygPane,EditorPane,ResizableImage,AudioBlock,
#   MermaidCodeBlock,EditorAiDock}.tsx, lib/editorMarkdown.ts (resolveMediaRefs/restoreMediaRefs),
#   lib/imageSizePresets.ts, lib/markdown.ts, hooks/useMediaUpload.ts, server/api/media/ (+ upload/, list/),
#   lib/photoNote.ts, components/media/{MediaManager,MediaCard}.tsx, components/settings/{SettingsPaneContent,
#   ActivityModal,ApiKeysModal}.tsx, lib/audit.ts, server/api/audit/, server/api/keys/, lib/apiAuth.ts,
#   components/layout/{Breadcrumb,HelpModal}.tsx, server/api/blog/{config,publish,unpublish}/, server/api/share/,
#   server/routes/share-target/route.ts, server/api/admin/users/, server/gate.ts, server/pages/guards.ts,
#   components/ui/{OfflineIndicator,ConflictDialog}.tsx, vite.config.mts (PWA)
#
# ACCOUNT: the PLAIN ACCOUNT (see 10-general-notes-and-files.feature header) unless a scenario says otherwise.
# Scenarios on blog config, admin, PWA shell, AI dock, recycle bin and the proxy matrix beyond the basics below live in
# 13-general-accounts-admin-blog-ai-pwa.feature; they were removed from here to avoid duplicates.
# <vault> = ORGANIZER_DIR/<user dir>/. Desktop viewport 1280x800.
#
# LOCATORS (verified in source):
#   header buttons ...... titles "Toggle sidebar (Ctrl+\)", "Save (Ctrl+S)", "Discover" (link), "My Blog" (link),
#                         "Search (Ctrl+P)", "Settings", "Help & shortcuts"
#   Code-mode toolbar ... button titles "Bold (Ctrl+B)", "Italic (Ctrl+I)", "Heading 1".."Heading 3",
#                         "Link (Ctrl+K)" (native prompt "URL:"), "Inline code", "Code block", "Table",
#                         "Task list item", "Horizontal rule"; with no selection it inserts the word "text"
#   View-mode toolbar ... titles "Undo (Ctrl+Z)", "Redo (Ctrl+Y)", "Heading level" (Paragraph, Heading 1-4), "Bold (Ctrl+B)",
#                         "Italic (Ctrl+I)", "Underline (Ctrl+U)", "Strikethrough", "Bullet list", "Task list", "Blockquote",
#                         "Code block", "Horizontal rule", "Text color", "Highlight", "Link (Ctrl+K)", "Insert table" /
#                         "Table options" (desktop only), "Insert image / media", "More options" (mobile only)
#   Settings pane ....... selects "Theme" (System/Light/Dark/Obsidian/Sepia/High Contrast) and "Font size"
#                         (12px/14px/16px/18px); checkbox "Spell check"; buttons "Configure Blog", "Manage Media",
#                         "Open Recycle Bin", "Recent changes", "Manage API Keys", "Connect coding agents" (MCP section; its
#                         modal content is covered in the MCP feature file), "Sign out". At 1280px the pane can
#                         be off-screen: scroll it into view. Every account gets a "Vault" section ("Enable encryption" or "Vault Security").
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

  Scenario Outline: Code-mode toolbar blocks and headings
    Given Code mode with an empty note
    When I click the toolbar button titled "<title>"
    Then the source contains "<result>"

    Examples:
      | title             | result                                  |
      | Heading 1         | # (a line starting with "# ")           |
      | Task list item    | - [ ]                                   |
      | Code block        | ```\ncode\n```                          |
      | Table             | \| Col 1 \| Col 2 \| Col 3 \|           |
      | Horizontal rule   | ---                                     |

  Scenario: A heading button replaces the existing heading level on the line
    Given Code mode and the cursor is on the line "## Title"
    When I click "Heading 1"
    Then that line is "# Title" and not "# ## Title"

  Scenario: The Code-mode toolbar is not shown in View mode and vice versa
    Given View mode
    Then the toolbar shows a "Heading level" control and no "Inline code" button
    When I choose "code" in the "Note actions" menu
    Then the toolbar shows "Inline code" and no "Heading level" control

  @pending
  Scenario: Ctrl+B and Ctrl+I work in Code mode
    # Pending: Toolbar.tsx titles say "(Ctrl+B)/(Ctrl+I)/(Ctrl+K)" but EditorPane registers no CodeMirror keymap for them
    Given Code mode and the word "text" is selected
    When I press Ctrl+B
    Then the source contains "**text**"

  Scenario: Ctrl+B and Ctrl+I work in View mode
    Given View mode and the word "bold" is typed and selected
    When I press Ctrl+B
    Then the "Bold (Ctrl+B)" button is active and after Ctrl+S "<vault>/doc.md" contains "**bold**"

  @pending
  Scenario: Ctrl+K opens the link popover in View mode
    # Pending: the "Link (Ctrl+K)" title has no keyboard handler in WysiwygPane/WysiwygToolbar
    Given View mode and a word is selected
    When I press Ctrl+K
    Then an input with placeholder "https://..." is shown

  Scenario: Link popover in View mode sets and removes a link
    Given View mode and the word "site" is selected
    When I click "Link (Ctrl+K)", type "https://example.com" and press Enter
    Then after Ctrl+S "<vault>/doc.md" contains "[site](https://example.com)"
    When I select it again, click "Link (Ctrl+K)", clear the input and click "Remove"
    Then the saved note no longer contains "](https://example.com)"
    # The popover's primary button reads "Set" with text in the input and "Remove" when empty; Escape closes it

  Scenario: Heading level dropdown in View mode
    Given View mode and the cursor in a paragraph
    When I click "Heading level" and choose "Heading 2"
    Then after Ctrl+S the line in "<vault>/doc.md" starts with "## "
    And the dropdown label now reads "Heading 2"

  Scenario: Table controls in View mode (desktop)
    Given View mode at 1280x800
    When I click "Insert table"
    Then a table is inserted and the button is now titled "Table options"
    When I open "Table options"
    Then the menu lists "Add row above", "Add row below", "Delete row", "Add column before", "Add column after", "Delete column" and "Delete table"
    When I choose "Delete table"
    Then the table is removed

  Scenario: Tables survive a save as GFM pipes
    Given View mode with a 2x2 table filled with "a","b","c","d"
    When I press Ctrl+S and open Code mode
    Then the source contains a header row with "a" and "b" followed by a "| --- | --- |" style separator row and a row with "c" and "d"

  Scenario: Task list toolbar button and checkbox round trip
    Given View mode
    When I click "Task list" and type "buy milk"
    And I press Ctrl+S
    Then "<vault>/doc.md" contains "- [ ] buy milk"
    When I tick the checkbox and press Ctrl+S
    Then "<vault>/doc.md" contains "- [x] buy milk"

  Scenario: Tab inserts two spaces outside a list and indents inside one
    Given View mode in an empty paragraph
    When I press Tab
    Then two spaces are inserted and focus stays in the editor
    When I start a bullet list item and press Tab
    Then the item is nested (the key is left to the list extension)

  Scenario: Select all in View mode selects only the note
    Given View mode with text in the note
    When I press Ctrl+A
    Then the selection covers the whole note body and the page outside the editor is not selected

  Scenario: Frontmatter edited in Code mode is kept when switching to View and saving
    Given "doc.md" on disk is "---\ntags: [a]\n---\n\nBody\n"
    When I open it in Code mode, change "tags: [a]" to "tags: [b]", switch to View, append " more" and press Ctrl+S
    Then "<vault>/doc.md" starts with "---\ntags: [b]\n---" and contains "Body more"
    And View mode never displayed "tags:"

  Scenario: Removing the frontmatter in Code mode removes it from the saved file
    Given "doc.md" on disk is "---\ntags: [a]\n---\n\nBody\n"
    When I open it in Code mode, delete the three frontmatter lines and press Ctrl+S
    Then "<vault>/doc.md" contains "Body"
    # The server's PUT injects a fresh date/source block when the body has none (see 10: "PUT /api/files injects frontmatter")

  Scenario: Unterminated or odd frontmatter does not lose content
    Given "doc.md" on disk is "---\nnot closed\n\nBody\n"
    When I open it in View mode and press Ctrl+S without editing
    Then "<vault>/doc.md" still contains "not closed" and "Body"

  Scenario: Mermaid shows the source while editing and the diagram once the cursor leaves
    Given View mode and a fenced block with language "mermaid" and "graph TD; A-->B"
    When the cursor is outside the block
    Then an <svg> inside .mermaid-diagram is shown and the raw <pre> is hidden
    When I click the diagram
    Then the diagram hides and the raw code with class "language-mermaid" is editable

  Scenario: An invalid Mermaid diagram shows a warning instead of crashing
    Given View mode and a fenced "mermaid" block "this is not a diagram"
    When the cursor leaves the block
    Then the block shows "⚠ Invalid diagram" and the rest of the note stays editable

  Scenario: Mermaid blocks serialize back to fenced markdown
    Given a rendered mermaid diagram in View mode
    When I press Ctrl+S
    Then "<vault>/doc.md" contains "```mermaid\ngraph TD; A-->B\n```"

  Scenario: Mermaid follows the dark themes
    Given a mermaid block rendered with theme "Light"
    When I switch Settings > Theme to "Dark" and re-enter and leave the block
    Then the re-rendered diagram uses the dark palette (the rendering reads the html class: dark, obsidian or high-contrast)

  Scenario: Spell check follows the setting in both editors
    When I untick the Settings checkbox "Spell check"
    Then .ProseMirror has attribute spellcheck="false" and localStorage "spellCheckEnabled" is "false"
    When I choose "code" in the "Note actions" menu
    Then .cm-content has attribute spellcheck="false"
    When I tick "Spell check" again and reload
    Then localStorage "spellCheckEnabled" is "true" and the editors spellcheck="true"

  Scenario: An invalid stored viewMode falls back to View
    Given localStorage "viewMode" is "bogus"
    When I reload and open a note
    Then it opens in View mode (.ProseMirror present)

  Scenario: A 1 MB note opens, edits and saves in both modes
    Given "<vault>/big.md" is written directly on disk with 20,000 lines of about 50 characters ending in the line "END-OF-BIG"
    When I open "big.md" in View mode and then in Code mode
    Then within 15 s the editor contains "END-OF-BIG" when scrolled to the bottom
    When I type "tail-edit" at the end and press Ctrl+S
    Then within 10 s "<vault>/big.md" ends with "tail-edit" and a PUT "/api/files" returned 200

  @manual
  Scenario: Large note stays responsive
    Given a 1 MB note
    When I scroll and type
    Then input latency stays acceptable

  Scenario: Help modal lists shortcuts
    When I click the header button titled "Help & shortcuts"
    Then a dialog "Keyboard Shortcuts & Features" lists "Ctrl + S", "Ctrl + P", "Ctrl + Shift + F", "Ctrl + \" and "Escape"
    And it says notes are auto-saved "30 seconds after your last keystroke, and every 60 seconds if unsaved"
    And its "Features" section includes "Two view modes", "Drag-to-resize images", "YAML frontmatter" and "Full-text search"

  Scenario: Help modal closes with Escape, the X button and a backdrop click
    When I open the Help dialog and press Escape
    Then it is gone
    When I open it and click the X in its header
    Then it is gone
    When I open it and click the dimmed backdrop
    Then it is gone
    When I open it and click inside the dialog body
    Then it stays open

  Scenario: Help modal scrolls on a short viewport
    Given a viewport of 1280x400
    When I open the Help dialog
    Then the dialog is at most 80% of the viewport high and its content scrolls inside it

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

  Scenario: Dropping a .txt file imports it as a note and places it first
    When I drop a file "ideas.txt" with body "Plain ideas" onto the editor
    Then "<vault>/ideastxt.md" exists with body containing "Plain ideas" and it is the first main-tree row
    # The name keeps the extension letters because the dot is slugified away

  Scenario: Dropping several files handles each kind
    When I drop "note.md", "shot.png" and "clip.mp3" in one drop
    Then the note is imported and opened, and both media files are uploaded and embedded in the note that is open afterwards

  Scenario: The drop overlay disappears when the drag leaves the window
    When I drag a file over the editor area and then away from it without dropping
    Then the overlay "Drop files to import (.md/.txt) or upload media" is gone

  Scenario: Dropping an image in Code mode inserts the reference at the cursor
    Given Code mode with the cursor between "A" and "B" in the line "AB"
    When I drop "shot.png"
    Then the source reads "A![shot.png](media://<uuid>.png)B" (insertAtCursor, not appended at the end)

  Scenario: Dropping an image in View mode appends to the end of the note
    Given View mode and a note with the body "Hello"
    When I drop "shot.png"
    Then the saved note body is "Hello" followed by a blank line and "![shot.png](media://<uuid>.png)"

  Scenario: Pasting an image in Code mode inserts a media reference
    Given Code mode
    When I paste a PNG from the clipboard (ClipboardEvent with a file item)
    Then POST "/api/media/upload" returns 200 and the source gains "![...](media://<uuid>.png)" at the cursor
    And the paste event's default (no raw bytes pasted) was prevented

  Scenario: Pasting plain text is not intercepted
    Given Code mode
    When I paste the text "just text"
    Then the source gains "just text" and no request to "/api/media/upload" is sent

  Scenario: The toolbar "Insert image / media" button uploads several files
    Given View mode
    When I choose two images through the button titled "Insert image / media" (hidden file input, accept image/*,audio/*,video/*,.heic,.heif)
    Then both are uploaded and both images appear in the note

  Scenario: Right-clicking an image offers size presets
    Given View mode with an embedded uploaded image
    When I right-click the image
    Then a menu headed "Image Size" lists "small (200px)", "medium (500px)" and "large (800px)"
    When I choose "medium (500px)" and press Ctrl+S
    Then "<vault>/doc.md" contains "|w:500](media://"
    And the menu closes (also on any click elsewhere)

  Scenario: An image can never be resized below 50 px
    Given View mode with an embedded image
    When I drag its [data-resize-handle] far to the left and release, then press Ctrl+S
    Then "<vault>/doc.md" contains "|w:50](media://"

  Scenario: Resizing keeps the alt text and other images untouched
    Given a note with two uploaded images with alt "one" and "two"
    When I resize the first to 300 px and press Ctrl+S
    Then the file contains "![one|w:300](media://" and the second image's reference is unchanged

  Scenario: Media manager shows an empty state and renames a file
    Given no media has been uploaded
    When I open Settings > "Manage Media"
    Then the panel shows no cards
    When media exists and I click a card name titled "<name> — click to rename", type "renamed.png" and press Enter
    Then the card shows "renamed.png"
    # Failure toasts: "Failed to rename media", "Failed to delete media"; copy toast "Markdown link copied"

  Scenario: "Copy link" in the media manager copies the markdown reference
    Given an uploaded "shot.png"
    When I click "Copy link" (title "Copy markdown link")
    Then a toast reads "Markdown link copied" and the clipboard holds "![shot.png](media://<uuid>.png)"

  @pending
  Scenario: Share target opens the created note
    # Pending: server/routes/share-target/route.ts redirects to "/editor/<path>", which 404s since per-note URLs were removed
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

  Scenario: Settings shows who is signed in, by name and email
    Given my entry in ORGANIZER_DIR/.users.json has a "name" (the one typed at /register)
    When I open Settings
    Then above "Sign out" I see my name (data-testid "settings-user-name") and my email under it

  Scenario: An older account's displayName shows too, without signing in again
    Given my entry in ORGANIZER_DIR/.users.json has "displayName": "Display Me" and no "name"
    When I reload and open Settings
    Then I see "Display Me" above my email
    When I add "name": "Name Me" to my entry and reload
    Then I see "Name Me" (a name beats a displayName)

  Scenario: An account with no name shows only its email
    Given my entry has neither "name" nor "displayName"
    When I open Settings
    Then I see my email above "Sign out" and no name line

  Scenario: Sign out
    When I open Settings and click "Sign out"
    Then I land on "/login"
    When I navigate to "/editor"
    Then I am redirected to "/login?callbackUrl=%2Feditor"

  Scenario Outline: Every theme sets its html class and persists
    When I open Settings and choose "<label>" in the "Theme" select
    Then <html> has class "<class>" (and no other theme class) and localStorage "theme" is "<key>"
    When I reload
    Then the same class is applied

    Examples:
      | label         | class         | key           |
      | Light         | (none)        | light         |
      | Dark          | dark          | dark          |
      | Obsidian      | obsidian      | obsidian      |
      | Sepia         | sepia         | sepia         |
      | High Contrast | high-contrast | high-contrast |

  Scenario: Font size options and effect
    When I open Settings
    Then the "Font size" select offers "12px", "14px", "16px" and "18px" and defaults to "16px"
    When I choose "12px"
    Then localStorage "fontSize" is "12" and the Code-mode editor's font size becomes 12px

  Scenario: The settings sections are all present
    When I open Settings
    Then it shows "Theme", "Font size", "Spell check", "Blog", "Media", "Recycle Bin", "Activity", "API Keys", "MCP" and "Sign out"
    And clicking "Connect coding agents" closes the drawer and opens the MCP modal
    And a plain account's "Vault" section offers only "Enable encryption" (no "Vault Security"); an encrypted account sees "Vault Security" instead

  Scenario: The Settings drawer closes with Escape
    Given the Settings drawer is open
    When I press Escape
    Then the drawer is gone

  Scenario: Sign out clears access to the editor but keeps device settings
    Given I chose theme "Dark"
    When I click "Sign out"
    Then I land on "/login" and localStorage "theme" is still "dark"
    # next-auth signOut({callbackUrl:'/login'}); local settings are not account data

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

  Scenario: Activity labels for every kind of change
    When I create a folder, upload an image, copy a note, delete and restore a note and delete the folder
    And I open Settings > "Recent changes"
    Then rows read "New folder", "Uploaded", "Copied", "Deleted", "Restored" and "Deleted folder" with their paths
    And a rename row shows the new path with the line "from <old path>" under it

  Scenario: Activity shows an empty state and loads with a spinner
    Given a vault with no recorded changes
    When I open "Recent changes"
    Then "Loading…" shows briefly and then "No activity recorded yet."

  Scenario: A failing audit request shows an error and keeps the dialog usable
    Given route GET "/api/audit" responds 500 {"error":"nope"}
    When I open "Recent changes"
    Then the error text "nope" is shown and the X button still closes the dialog

  Scenario: The activity filter row appears only when API-key entries exist
    Given every audit entry has via "session"
    When I open "Recent changes"
    Then no "All", "Web" or "API key" buttons are rendered

  @cli
  Scenario: Filtering to Web hides API-key rows
    Given audit entries from the session and from an API key labelled "audit-cli"
    When I open "Recent changes" and click "Web"
    Then only session entries remain and each is labelled "Web"
    When I click "All"
    Then both kinds are listed

  Scenario: Activity groups by day with Today and Yesterday headings
    Given ".audit.json" holds entries from now, from 26 hours ago and from 5 days ago
    When I open "Recent changes"
    Then headings "Today", "Yesterday" and a dated heading appear in that order

  Scenario: The activity dialog closes with its X button
    When I open "Recent changes" and click the X
    Then the dialog is gone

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

  Scenario: The key dialog starts with an empty list and offers four expiry choices
    When I open "Manage API Keys" with no keys
    Then it shows "No API keys yet." and a "Generate a new key" form
    And the expiry select offers "30 days", "90 days", "1 year" and "Never"

  Scenario: A key with no expiry reads "expires never"
    When I generate a key labelled "forever" with expiry "Never"
    And I click "Done"
    Then "Existing keys" lists "forever" with "created" and "expires never"

  Scenario: Pressing Enter in the label box generates the key
    When I type "enter-key" into the "Label (e.g. my-laptop-cli)" box and press Enter
    Then the new-key panel with "will not be shown again" appears

  Scenario: A revoked key stays listed, marked, without a revoke button
    Given the key "my-laptop-cli" was revoked
    When I open "Manage API Keys"
    Then its row shows "revoked" and has no button titled "Revoke key"
    # Tombstones disappear after AUDIT_RETENTION_DAYS (see 13)

  Scenario: Dismissing the revoke confirm keeps the key
    Given an active key "my-laptop-cli"
    When I click "Revoke key" and dismiss the confirm
    Then the key is not marked "revoked"

  Scenario: The list shows when a key was last used
    Given the CLI used the key "my-laptop-cli" once
    When I open "Manage API Keys"
    Then its row ends with "last used <date>"

  @login-password
  Scenario: On an encrypted vault the dialog also asks for the Vault Password
    Given the password account (unlocked)
    When I open "Manage API Keys"
    Then the generate form has an input with placeholder "Vault Password (to link this key to your vault)"
    When I click "Generate key" with a label but without the password
    Then the error "Vault Password is required to link this key to your vault" is shown
    # The rest of the encrypted flow is in 06c-cli-and-api-keys.feature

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

  # ---------- PWA / offline (service worker only in a production build: bun run build && bun run start) ----------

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

  # ---------- keyboard and accessibility ----------
  # The app is built with plain <div>s and titles rather than ARIA roles: the dialogs have no role="dialog"/aria-modal and
  # there is no focus trap. Scenarios record what holds today; @pending ones document gaps.

  Scenario: Icon-only controls carry a title as their accessible name
    Then the header buttons "Toggle sidebar (Ctrl+\)", "Save (Ctrl+S)", "Search (Ctrl+P)", "Settings" and "Help & shortcuts" have a title
    And row menu buttons have aria-label "More actions" and the Recent toggle has aria-expanded and a title "Collapse Recent"/"Expand Recent"

  Scenario: Tree rows are keyboard focusable
    When I press Tab repeatedly from the sidebar header
    Then focus reaches a tree row (dnd-kit adds role="button" and tabindex="0")
    And pressing Delete on it deletes that note (see 10)

  @pending
  Scenario: Enter or Space on a focused tree row opens the note
    # Pending: rows open on click only; no Enter/Space handler and no KeyboardSensor
    Given a tree row has keyboard focus
    When I press Enter
    Then the note opens

  Scenario: Dialogs put focus in their first field
    When I press Ctrl+P
    Then the search input has focus
    When I press Escape and click "New Folder"
    Then the "Folder name" input has focus

  @pending
  Scenario: Dialogs trap focus and expose role="dialog"
    # Pending: SearchModal, HelpModal, NewFolderDialog, ActivityModal and ApiKeysModal are plain divs
    Given the Help dialog is open
    When I press Tab 30 times
    Then focus never leaves the dialog
    And the dialog element has role="dialog" and aria-modal="true"

  Scenario Outline: Escape closes each settings-launched dialog
    Given I opened "<entry>" from Settings (the drawer closes itself when a sub-dialog opens)
    When I press Escape
    Then the dialog is gone and the editor is usable again

    Examples:
      | entry                 |
      | Recent changes        |
      | Manage API Keys       |
      | Connect coding agents |

  Scenario: The title rename input is reachable and labelled by its visible text
    When I click h1[title="Click to rename"]
    Then the focused element is a text input holding the current name without ".md"

  Scenario: The high-contrast theme keeps text readable
    When I choose "High Contrast" in Settings
    Then the computed contrast ratio between the editor text and its background is at least 7:1
    # WCAG AAA for the high-contrast theme; use a contrast-ratio helper on getComputedStyle values

  Scenario: Reduced motion does not break dialogs
    Given the browser emulates prefers-reduced-motion: reduce
    When I open and close Settings, Search and Help
    Then each opens and closes normally

  # ---------- mobile viewport (390x844, touch) ----------

  Scenario: The mobile "More" menu reaches Discover, My Blog, Settings and Help
    Given a 390x844 touch viewport
    When I tap the header button titled "More"
    Then a menu lists "Discover", "My Blog", "Settings" and "Help & shortcuts"
    When I tap "Settings"
    Then the menu closes and the Settings pane slides in full-screen
    When I tap outside an open "More" menu
    Then the menu closes

  Scenario: The View toolbar collapses secondary tools behind "More options" on a phone
    Given a 390x844 touch viewport with a note open in View mode
    Then the toolbar shows "More options" and no "Insert table" or "Table options" button
    When I tap "More options"
    Then a second row appears with Underline, Strikethrough, alignment, ordered list, blockquote, code and rule buttons
    When I tap it again
    Then the second row is hidden

  Scenario: A long-press on an image offers the size presets on touch
    Given a 390x844 touch viewport and a note with an uploaded image in View mode
    When I long-press the image
    Then the "Image Size" menu appears
    # WysiwygPane handleTouchStart/End; the pinch gesture also resizes (min 50 px) and persists "|w:NNN"

  Scenario: Search works on a phone and returns to the note
    Given a 390x844 touch viewport
    When I tap the header button titled "Search (Ctrl+P)", type "alpha" and tap "alpha.md"
    Then "alpha.md" opens, the dialog closes and the sidebar is hidden

  @manual
  Scenario: The hardware Back button dismisses overlays before leaving the installed app
    Given the installed PWA (display-mode: standalone) on Android with a note open
    When I press Back
    Then the sidebar explorer returns
    When I open Settings and press Back
    Then Settings closes first
    When I press Back at the explorer
    Then the app exits
    # hooks/useMobileBackButton.ts is a no-op outside standalone mode, so it cannot be driven in a normal tab

  @manual
  Scenario: Safe-area insets and the on-screen keyboard
    Given an iPhone with the PWA installed
    When I focus the editor and the keyboard opens
    Then the header stays visible and the caret is not covered
