# Covers: app/api/files/route.ts (+ rename/, copy/), app/api/folders/route.ts, app/api/recycle/ (+ restore/),
#   lib/fileSystem.ts (resolveSafePath, renameFile, findAvailableName, deleteFolder), lib/recycle.ts,
#   lib/orderStore.ts (prependToOrdering), lib/offlineMutations.ts, hooks/useAppShellCore.ts (createNewFile,
#   createFromDraft, confirmNewFolder), hooks/useEditor.ts (save, auto-rename, autosave), store/editorStore.ts,
#   components/layout/{Breadcrumb,NoteMenu,AppShellDesktop}.tsx, components/Sidebar/{FileTree,TreeNode,ContextMenu}.tsx,
#   components/ui/NewFolderDialog.tsx, components/RecycleBinModal.tsx, lib/treeMove.ts
#
# ACCOUNT: unless a scenario says otherwise these run on the PLAIN ACCOUNT: a Google-signed-in account that chose
#   "Not now — keep using notes without encryption" at the vault prompt (password accounts are always encrypted,
#   so they cannot be the plain account). The UI behaviour is the same on an unlocked encrypted vault, but
#   @plain-only scenarios assert plaintext on disk and will fail there.
# <vault> = ORGANIZER_DIR/<user dir>/ read directly from disk. Viewport 1280x800 (desktop layout, "lg").
#
# LOCATORS (verified in source):
#   tree row ............ [data-tree-node][data-path="<path>"]  (label = file name WITHOUT ".md"; a pinned/recent
#                         note has extra copies in the "Pinned"/"Recent" sections: the main-tree row is the LAST match)
#   row menu ............ right-click the row, or hover it and click button[title="More actions"]
#   sidebar header ...... buttons "New Note", "New Folder", title "Refresh file tree", title "Folder view"
#   note title .......... h1[title="Click to rename"]; click -> text input; Enter/blur/Tab commit, Escape cancels
#   note menu ........... button[title="Note actions"] (text "⋯"): "view", "code" (shown capitalised), "Close",
#                         "Copy", "Download", "Share link", "Publish"/"Unpublish", "Delete"
#   editors ............. View mode = .ProseMirror (TipTap); Code mode = .cm-content (CodeMirror)
#   unsaved marker ...... header button[title="Save (Ctrl+S)"] gets a dot and is clickable; the tree row shows "●"
#   toasts .............. auto-dismiss after 4 s: assert immediately after the action
# There is NO tab strip: several notes can be open (store/editorStore openTabs) but only the active one is shown.
# DO NOT use playwright `drag` for tree moves: use the real-pointer recipe in 00-conventions.md.
# Context-menu "Rename" and some deletes use native prompt()/confirm(): answer them with dialog-accept/dismiss.

@ui @general
Feature: Core note and file management

  Background:
    Given I am signed in at "/editor" as the plain account
    And the vault is empty (fresh vault dir)

  # ---------- creating ----------

  @smoke
  Scenario: New Note creates "new-note.md" and renames it from its first line on first save
    When I click the sidebar button "New Note"
    Then "<vault>/new-note.md" exists and its row is the first row of the tree
    And the note is open in View mode with title "new-note"
    # No naming prompt by design (hooks/useEditor.ts NEW_NOTE_RE auto-rename)
    When I type "My first note" into .ProseMirror and press Ctrl+S
    Then within 5 s "<vault>/my-first-note.md" exists and "<vault>/new-note.md" does not
    And the note title shows "my-first-note"

  Scenario: A second New Note while "new-note.md" exists becomes "new-note-1.md"
    Given "new-note.md" exists
    When I click "New Note"
    Then "<vault>/new-note-1.md" exists

  Scenario: Duplicate first-line titles get a numeric suffix, never overwrite
    Given "my-first-note.md" exists with body "original"
    When I create a New Note, type "My first note" and press Ctrl+S
    Then "<vault>/my-first-note-2.md" exists
    And "<vault>/my-first-note.md" still contains "original"

  Scenario: The auto-rename slug uses at most 5 words and only for new-note files
    When I create a New Note, type "# One two three four five six" and press Ctrl+S
    Then "<vault>/one-two-three-four-five.md" exists
    When I rename it to "kept" via the title and later change its first line and save
    Then the file is still "kept.md"

  Scenario: Draft pane creates a note when nothing is open (desktop only)
    Given no note is open
    Then the editor shows the placeholder "Start writing…"
    When I type "Draft idea" and wait 3 s without saving
    Then "<vault>/draft-idea.md" exists and is open

  Scenario: New notes land at the top of their folder, not alphabetically
    Given notes "a.md" and "b.md" exist
    When I click "New Note" and save it with first line "zzz"
    Then the first main-tree row has data-path "zzz.md"
    And "<vault>/.app-state.json" field "ordering.userRoot" starts with "zzz.md"
    # The prepend happens on create (new-note.md); the auto-rename keeps that slot via renameInOrdering.

  @api
  Scenario: placeAtTop is opt-in on POST /api/files and POST /api/folders
    Given "a.md" and "b.md" were written directly on disk and no GET "/api/files" has run since (so ".app-state.json" has no ordering)
    When I POST "/api/files" with {"path":"z.md","content":"x","placeAtTop":true}
    Then the response is 200 and "ordering.userRoot" in ".app-state.json" is ["z.md","a.md","b.md"]
    When I POST "/api/files" with {"path":"y.md","content":"x"}
    Then "ordering.userRoot" does not start with "y.md"
    When I POST "/api/folders" with {"path":"top","placeAtTop":true}
    Then "ordering.userRoot" starts with "top"

  Scenario: Create a note inside a folder via the context menu
    Given a folder "work"
    When I right-click the "work" row and choose "New note here"
    Then "<vault>/work/new-note.md" exists, "work" is expanded and the note is open

  Scenario: Create a folder with the New Folder dialog
    When I click "New Folder"
    Then a dialog titled "New Folder" with placeholder "Folder name" is shown and "Create" is disabled
    When I type "work" and click "Create"
    Then "<vault>/work/" exists and "work" is the first main-tree row
    And pressing Escape in the dialog instead would have cancelled it

  @plain-only
  Scenario: New notes receive date and source frontmatter
    When I create a New Note
    Then "<vault>/new-note.md" starts with "---\ndate: '" and contains "source: web\n---"
    And Code mode (.cm-content) shows the "date:" and "source: web" lines
    And View mode (.ProseMirror) shows neither line

  @api
  Scenario: POST /api/files refuses to overwrite and validates input
    Given "a.md" exists
    When I POST "/api/files" with {"path":"a.md","content":"new"}
    Then the response is 409 with error "File already exists: a.md"
    When I POST "/api/files" with {"content":"x"}
    Then the response is 400 with error "path required"

  @api
  Scenario: Paths outside the vault are refused
    When I POST "/api/files" with {"path":"../evil.md","content":"x"}
    Then the response is 500 with error "Path traversal detected"
    And no file "evil.md" exists in ORGANIZER_DIR or its parent
    # Suspicious: traversal is a client error but returns 500 (lib/fileSystem.ts resolveSafePath throws a plain Error)

  Scenario: Renaming through the title to "../evil" is refused
    Given "a.md" is open
    When I click the title, type "../evil" and press Enter
    Then a toast reads "Could not rename: Path traversal detected"
    And "<vault>/a.md" still exists

  # ---------- opening, saving ----------

  @smoke
  Scenario: Open, edit and save with Ctrl+S
    Given "first.md" exists
    When I click its row, type "hello world" into the editor and press Ctrl+S
    Then a PUT "/api/files" returns 200 and the Save button (title "Save (Ctrl+S)") loses its dot
    And the row no longer shows "●"
    And after reloading "/editor" and opening "first.md" the editor contains "hello world"

  Scenario: Unsaved markers appear while editing
    Given "first.md" is open
    When I type "x"
    Then button[title="Save (Ctrl+S)"] shows a dot and the "first.md" row shows "●"
    When I click that Save button
    Then both markers disappear

  Scenario: Several open notes, one visible; Close activates the next
    Given "a.md" and "b.md" exist
    When I open "a.md" then "b.md"
    Then the title shows "b" and the URL path is "/editor"
    When I choose "Close" from the "Note actions" menu
    Then the title shows "a"
    When I choose "Close" again
    Then no note is open and (desktop) the draft placeholder "Start writing…" is shown

  Scenario: Per-note URLs do not exist
    When I navigate to "/editor/work/plan.md"
    Then the response is 404 (the active note lives in sessionStorage, not the URL)

  Scenario: The URL stays on /editor
    When I open, create, rename and move notes
    Then the path is always "/editor"

  Scenario: Ctrl+W on a dirty note asks first
    Given "a.md" is open with unsaved changes
    When I press Ctrl+W
    Then a confirm dialog says "Unsaved changes. Close anyway?"
    When I dismiss it
    Then "a.md" is still open and dirty
    # Browsers may swallow Ctrl+W before the page sees it; if so mark this run @manual

  Scenario: Closing a dirty note from the ⋯ menu does not prompt, but the edit is not lost
    Given "a.md" is open and I typed "unsaved-77" without saving
    When I choose "Close" from the "Note actions" menu
    Then no dialog appears and the note closes
    And within 45 s "<vault>/a.md" contains "unsaved-77" (pushed from the local cache by the 30 s sync loop)

  # ---------- view modes ----------

  Scenario: Toggle between View and Code mode via the ⋯ menu
    Given a note whose file has frontmatter "tags: [x]" and body "Body"
    When I choose "code" in the "Note actions" menu
    Then .cm-content shows "---", "tags: [x]" and "Body"
    When I choose "view"
    Then .ProseMirror shows "Body" and not "tags:"

  Scenario: Last view mode is remembered
    Given I chose "code" in the "Note actions" menu
    Then localStorage "viewMode" is "code"
    When I reload and open a note
    Then it opens in Code mode (.cm-content is present)

  @plain-only
  Scenario: Frontmatter survives an edit in View mode
    Given "fm.md" on disk is "---\ntags: [x]\ntitle: Keep\n---\n\nBody\n"
    When I open it in View mode, append " more" to the body and press Ctrl+S
    Then "<vault>/fm.md" still starts with "---\ntags: [x]\ntitle: Keep\n---"
    And contains "Body more"

  # ---------- autosave ----------
  # Two independent mechanisms also push dirty notes: the 30 s debounce/60 s interval (hooks/useEditor.ts) and
  # the 30 s sync loop (hooks/useSyncLoop.ts). Assert "saved within N s", not which mechanism did it.

  Scenario: Autosave without Ctrl+S
    Given "a.md" is open
    When I type "auto-1" and do nothing for 35 s
    Then "<vault>/a.md" contains "auto-1" and the Save button has no dot

  Scenario: Edits during continuous typing are still saved within about a minute
    Given "a.md" is open
    When I type one character every 5 s for 70 s
    Then a PUT "/api/files" for "a.md" was sent before the typing stopped

  # ---------- rename / move / copy / delete ----------

  @smoke
  Scenario: Rename by clicking the title
    Given "a.md" is open
    When I click h1[title="Click to rename"], replace the text with "renamed" and press Enter
    Then POST "/api/files/rename" with {"oldPath":"a.md","newPath":"renamed.md"} returns 200
    And the title and the tree show "renamed", and "<vault>/a.md" is gone

  Scenario: A typed .md suffix in the title is not doubled
    When I rename the open note to "name.md" via the title
    Then the file on disk is "name.md", not "name.md.md"

  Scenario: Rename via the context menu
    Given "a.md" exists
    When I right-click the "a.md" row, choose "Rename" and accept the prompt "New name:" with "c"
    Then "<vault>/c.md" exists and "<vault>/a.md" does not

  @pending
  Scenario: A typed .md suffix in the context-menu rename is not doubled
    # Pending: ContextMenu.handleRename appends ".md" unconditionally, so "c.md" becomes "c.md.md" (Breadcrumb strips it)
    When I right-click "a.md", choose "Rename" and accept the prompt with "c.md"
    Then "<vault>/c.md" exists

  Scenario: Rename collision never overwrites
    Given "a.md" (body "A") and "b.md" (body "B") exist and "a.md" is open
    When I rename it to "b" via the title
    Then a toast reads "Could not rename: File already exists: b.md"
    And "<vault>/a.md" contains "A" and "<vault>/b.md" contains "B"

  @api
  Scenario: Rename API: 409 on collision, case-only rename allowed
    Given "a.md" and "b.md" exist
    When I POST "/api/files/rename" with {"oldPath":"a.md","newPath":"b.md"}
    Then the response is 409 with error "File already exists: b.md" and "b.md" is unchanged
    When I POST "/api/files/rename" with {"oldPath":"a.md","newPath":"A.md"}
    Then the response is 200 and the tree lists "A.md"
    When I POST "/api/files/rename" with {"oldPath":"A.md"}
    Then the response is 400 with error "oldPath and newPath required"

  Scenario: Drag a note onto a folder
    Given "a.md" is open and a folder "work" exists
    When I drag the "a.md" row onto the "work" row with real pointer steps
    Then "<vault>/work/a.md" exists, "work" is expanded and the open note's folder line reads "work"

  Scenario: Cannot drop a folder into its own descendant
    Given folders "work" and "work/sub"
    When I drag "work" onto "work/sub"
    Then no POST "/api/files/rename" is sent and the tree is unchanged

  Scenario: Dropping onto the current parent folder is a no-op
    Given "work/a.md" exists
    When I drag "work/a.md" onto the "work" row
    Then no POST "/api/files/rename" is sent

  Scenario: Cut and paste moves; Copy and paste duplicates with a free name
    Given "a.md" and a folder "work"
    When I right-click "a.md", choose "Copy", right-click empty tree space and choose "Paste"
    Then "<vault>/a copy.md" exists
    When I repeat the copy and paste
    Then "<vault>/a copy 2.md" exists
    When I right-click "a.md", choose "Cut", right-click "work" and choose "Paste"
    Then "<vault>/work/a.md" exists and "<vault>/a.md" does not

  @api
  Scenario: Copy API resolves names and reports per-item failures
    Given "a.md" and folder "work" containing "x.md"
    When I POST "/api/files/copy" with {"items":[{"path":"a.md","type":"file"}],"destFolder":""}
    Then the response is 200 with copied [{"oldPath":"a.md","newPath":"a copy.md"}]
    When I POST "/api/files/copy" with {"items":[{"path":"work","type":"folder"}],"destFolder":"work"}
    Then the response is 200 and failed[0].error is "Cannot copy a folder into itself or a descendant"
    When I POST "/api/files/copy" with {"items":[],"destFolder":""}
    Then the response is 400 with error "items and destFolder required"

  @smoke
  Scenario: Delete from the ⋯ menu moves the note to the recycle bin
    Given "a.md" is open
    When I choose "Delete" from the "Note actions" menu
    # No confirmation dialog by design: the note stays recoverable
    Then the note closes and its row disappears
    And "<vault>/a.md" is gone and "<vault>/.recycle/" holds a file "a__<uuid>.md"
    And "<vault>/.recycle/.recycle.json" lists an entry with fileName "a.md" and fileLocation ""

  Scenario: Delete from the context menu shows a toast
    When I right-click "a.md" and choose "Delete"
    Then a toast reads "a.md deleted successfully"

  Scenario: Folder delete is allowed only when empty
    Given folder "work" contains "plan.md"
    When I right-click "work" and choose "Delete"
    Then a toast reads "work Folder is not Empty" and "work" remains
    When I delete "work/plan.md" and then delete "work"
    Then a toast reads "work deleted successfully" and "<vault>/work/" is gone

  @api
  Scenario: Folder delete API
    Given folder "work" contains "plan.md"
    When I DELETE "/api/folders?path=work"
    Then the response is 409 with error "Folder is not empty"
    When I DELETE "/api/files?path=work/plan.md" and then DELETE "/api/folders?path=work"
    Then both responses are 200 with {"ok":true}

  Scenario: Copy and Download from the ⋯ menu
    Given "a.md" is open with body "copy-me"
    When I choose "Copy" from the "Note actions" menu
    Then the clipboard text contains "copy-me" (grant clipboard-read permission to the context)
    When I choose "Download"
    Then a download named "a.md" starts

  # ---------- recycle bin (Settings > "Recycle Bin" > "Open Recycle Bin") ----------

  Scenario: Restore from the recycle bin
    Given "a.md" was deleted
    When I open Settings (button title "Settings") and click "Open Recycle Bin"
    Then a dialog titled "Recycle Bin (1)" shows a card "a.md" with location "/"
    When I click "Restore" on it
    Then a toast reads "Restored a.md" and "a.md" is back in the tree

  Scenario: Restore when the name is taken
    Given "a.md" was deleted and a new "a.md" exists
    When I restore the bin entry
    Then a toast reads "Restored a (restored 1).md" and both files exist

  @api
  Scenario: Restore API conflict policy
    Given "a.md" is in the bin with id <id> and a new "a.md" exists
    When I POST "/api/recycle/restore" with {"id":"<id>","conflict":"fail"}
    Then the response is 409 with {"conflict":true,"destPath":"a.md"}
    When I POST "/api/recycle/restore" with {"id":"nope"}
    Then the response is 404

  Scenario: Permanently delete one entry
    Given "a.md" is in the bin
    When I click the button titled "Delete permanently" and accept the confirm 'Permanently delete "a.md"? This cannot be undone.'
    Then the card disappears and its file under "<vault>/.recycle/" is gone

  Scenario: Empty the recycle bin
    Given two notes are in the bin
    When I click "Empty Bin" and accept the confirm "Permanently delete all 2 item(s) in the recycle bin? This cannot be undone."
    Then a toast reads "Recycle bin emptied" and the dialog shows "Recycle bin is empty."

  Scenario: Restored notes return to their folder, recreating it if missing
    Given "work/a.md" was deleted and then the empty folder "work" was deleted
    When I restore the bin entry (location "work")
    Then "<vault>/work/a.md" exists again
