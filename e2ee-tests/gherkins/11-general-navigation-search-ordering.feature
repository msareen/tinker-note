# Covers: components/Sidebar/{FileTree,TreeNode,ContextMenu,SortBadge,ColumnExplorer,ColumnRow}.tsx,
#   store/{sortStore,toastStore,recentsStore,explorerStore}.ts, lib/treeSort.ts, lib/treeMove.ts,
#   server/api/order/route.ts (+ pin/), lib/orderStore.ts, lib/appState.ts, server/api/app-state/recents/,
#   components/SearchModal.tsx, hooks/useSearch.ts, lib/noteCache.ts#searchNotes, server/api/search/route.ts,
#   hooks/useAppShellCore.ts (keyboard shortcuts)
#
# ACCOUNT: the PLAIN ACCOUNT (see 10-general-notes-and-files.feature header) unless a scenario says otherwise.
#   GET /api/search returns 409 {"error":"vault-encrypted"} for any account that has a .vault.json.
# <vault> = ORGANIZER_DIR/<user dir>/. Desktop viewport 1280x800.
#
# STATE FILES: "<vault>/.app-state.json" = {"recents":[...],"ordering":{"userRoot":[names],"<folder>":[names],
#   "__pinned__":[full paths]},"vaultEncryptionSkipped":...}. Sort mode lives ONLY in localStorage "tree-sort-mode"
#   (manual | name-asc | name-desc | modified-desc | modified-asc). Folder expansion: localStorage
#   "folder-expanded:<path>" ("false" = collapsed; folders are EXPANDED by default). "recent-collapsed" = "1"/"0".
#
# LOCATORS (verified in source):
#   tree row ........ [data-tree-node][data-path="<path>"] (last match = main tree; Pinned/Recent hold copies)
#   section headers . "Pinned" and "Recent" (rendered uppercase by CSS); Recent toggle title "Collapse Recent"/"Expand Recent"
#   SortBadge ....... header button: title "Sort files" in Manual (bare icon, no text);
#                     title "Sorted view: <full label> — click to change or save" + short text when sorted
#   sort picker ..... back row "Sort files"; modes "Manual (custom order)", "Name (A → Z)", "Name (Z → A)",
#                     "Modified (newest first)", "Modified (oldest first)"; hint "A view on this device only.
#                     Drag-to-reorder needs Manual."; "Save this order" (only when sorted)
#   context "Sort" row shows the current mode: "Manual", "Name", "Modified" (label text before " (")
#   search dialog ... input placeholder "Search files… (: for content search)" / "Search content…";
#                     mode toggle button text "filename" / "content"; states "Searching…", "No results"
# DO NOT use playwright `drag`; use the real-pointer recipe in 00-conventions.md (>5 px moves).

@ui @general
Feature: Sidebar, pinning, ordering, search and quick open

  Background:
    Given I am signed in at "/editor" as the plain account
    And the vault holds "alpha.md", "beta.md", "gamma.md" and folder "work" containing "plan.md"
    And localStorage "tree-sort-mode" is unset (Manual)

  # ---------- pin (PUT /api/order/pin) ----------

  @smoke
  Scenario: Pin a note to the top
    When I right-click the "gamma.md" row and choose "Pin to top"
    Then PUT "/api/order/pin" with {"path":"gamma.md","pinned":true} returns 200
    And a "Pinned" section above the tree lists "gamma" with a pin icon
    And "gamma.md" also stays in its normal place in the main tree
    And "ordering.__pinned__" in "<vault>/.app-state.json" is ["gamma.md"]
    And right-clicking "gamma.md" now offers "Unpin"

  Scenario: Pins survive a reload
    Given "gamma.md" is pinned
    When I reload "/editor"
    Then the "Pinned" section still lists "gamma"

  Scenario: Unpin
    Given "gamma.md" is pinned
    When I right-click it and choose "Unpin"
    Then the "Pinned" section disappears (no pins left)

  Scenario: Pin a folder
    When I right-click "work" and choose "Pin to top"
    Then the "Pinned" section lists "work"

  @api
  Scenario: Pin API validation
    When I PUT "/api/order/pin" with {"path":"","pinned":true}
    Then the response is 400 with error "path must be a non-empty string"
    When I PUT "/api/order/pin" with {"path":"alpha.md","pinned":"yes"}
    Then the response is 400 with error "pinned must be a boolean"

  @two-clients
  Scenario: Pins are shared across devices
    Given I pin "gamma.md" in browser A
    When browser B clicks button[title="Refresh file tree"]
    Then browser B shows "gamma" in the "Pinned" section

  # ---------- recent (.app-state.json "recents", max 5) ----------

  Scenario: Recently opened notes are tracked, newest first
    When I open "alpha.md" then "beta.md"
    Then GET "/api/app-state/recents" returns {"recents":["beta.md","alpha.md"]} (order)
    # The sidebar Recent section is a frozen snapshot; it updates on Refresh or reload
    When I click button[title="Refresh file tree"]
    Then the "Recent" section lists "beta" above "alpha"

  Scenario: Recent excludes pinned notes and keeps at most 5
    Given notes "n1.md" … "n4.md" also exist and "alpha.md" is pinned
    When I open all 8 notes one after another (alpha.md first) and click Refresh
    Then the "Recent" section shows at most 5 rows and none of them is "alpha"

  Scenario: The Recent section can be collapsed
    When I click the button titled "Collapse Recent"
    Then its rows hide and localStorage "recent-collapsed" is "1"

  @two-clients
  Scenario: Recent notes are shared across devices
    Given browser A opened "alpha.md" then "beta.md"
    When browser B reloads "/editor"
    Then browser B's "Recent" section lists "beta" above "alpha"

  Scenario: Deleting a pinned note removes its pin and its Recent entry
    Given "gamma.md" is pinned and was opened
    When I delete "gamma.md"
    Then the "Pinned" section disappears, "ordering.__pinned__" no longer contains "gamma.md" and GET "/api/app-state/recents" no longer lists it
    # DELETE /api/files runs removeFromOrdering + removeRecentPath

  Scenario: Renaming a pinned note keeps it pinned under the new name
    Given "gamma.md" is pinned
    When I rename it to "omega" via the title
    Then the "Pinned" section lists "omega" and "ordering.__pinned__" is ["omega.md"]

  Scenario: Pinned entries keep the order they were pinned in
    When I pin "gamma.md" and then "alpha.md"
    Then "ordering.__pinned__" is ["gamma.md","alpha.md"] and the "Pinned" section lists gamma above alpha

  Scenario: Folders never appear in Recent
    When I open "alpha.md" and click the "work" folder row
    Then after Refresh the "Recent" section lists "alpha" and not "work"

  Scenario: Pinned and Recent rows open the note and act like tree rows
    Given "gamma.md" is pinned
    When I click the "gamma" row in the "Pinned" section
    Then "gamma.md" opens
    When I right-click that row
    Then the file context menu offers "Unpin"

  @two-clients
  Scenario: Manual order is shared across devices
    Given I drag "gamma.md" above "alpha.md" in browser A
    When browser B clicks button[title="Refresh file tree"]
    Then browser B lists "gamma" above "alpha"

  Scenario: A renamed note keeps its slot in the manual order
    Given the manual root order is gamma, alpha, beta, work
    When I rename "alpha.md" to "zed.md" via the context menu
    Then the root rows are gamma, zed, beta, work
    # renameInOrdering

  Scenario: A deleted note leaves the saved order
    Given "ordering.userRoot" lists "alpha.md"
    When I delete "alpha.md"
    Then "ordering.userRoot" no longer contains it

  Scenario: Items missing from the saved order sort alphabetically after the ordered ones
    Given "ordering.userRoot" is ["gamma.md"] on disk and "alpha.md", "beta.md" are not listed
    When I click Refresh
    Then the root rows start with gamma and the unknown items follow alphabetically

  # ---------- manual ordering ----------

  Scenario: Drag to reorder within a folder (Manual mode)
    When I drag the "gamma.md" row onto the gap above "alpha.md" with real pointer steps
    Then PUT "/api/order" with {"folderPath":"","order":[...]} returns 200 and "gamma.md" comes before "alpha.md"
    And after a reload the order is the same

  @api
  Scenario: Order API single and batch forms
    When I PUT "/api/order" with {"folderPath":"","order":["gamma.md","beta.md","alpha.md","work"]}
    Then the response is 200 and "ordering.userRoot" equals that list
    When I PUT "/api/order" with {"folders":[{"folderPath":"","order":["alpha.md","beta.md","gamma.md","work"]},{"folderPath":"work","order":["plan.md"]}]}
    Then the response is 200 and both "userRoot" and "work" keys are written
    When I PUT "/api/order" with {"folders":[]}
    Then the response is 400 with error "no folders to order"
    When I PUT "/api/order" with {"folderPath":"","order":["a/b.md"]}
    Then the response is 400 with error "Invalid entry in order: a/b.md"

  Scenario: An order saved by the CLI or MCP shows up in the sidebar
    Given "tinkernote reorder gamma.md --top" (or MCP reorder_note {path:"gamma.md", position:"top"}) was run
    When I click Refresh in Manual mode
    Then the root rows start with gamma
    # Same PUT /api/order as a drag; see 06c "reorder" and 08 "reorder_note"

  # ---------- local sort view ----------

  Scenario: SortBadge in Manual is a bare icon
    Then the sidebar header shows a button titled "Sort files" with no text

  Scenario Outline: Local sort modes
    When I click the SortBadge and choose "<mode label>"
    Then root rows are ordered <order>
    And the SortBadge text is "<badge>" and its title starts with "Sorted view: <mode label>"
    And localStorage "tree-sort-mode" is "<key>"

    Examples:
      | mode label              | order                                         | badge  | key           |
      | Name (A → Z)            | alpha, beta, gamma, work                      | A → Z  | name-asc      |
      | Name (Z → A)            | work, gamma, beta, alpha                      | Z → A  | name-desc     |
      | Modified (newest first) | most recently modified first (folders by newest descendant) | Newest | modified-desc |
      | Modified (oldest first) | least recently modified first                 | Oldest | modified-asc  |

  Scenario: Sort is local to this device
    Given I chose "Name (Z → A)"
    Then no PUT "/api/order" was sent and "<vault>/.app-state.json" is byte-identical to before
    And a second browser context still shows the Manual order
    When I reload
    Then the Z → A view is still active

  Scenario: Reordering is blocked while sorted, with a bottom-left toast
    Given the "Name (A → Z)" view is active
    Then no drop gaps are rendered between rows
    When I drag "gamma.md" onto the "alpha.md" row
    Then a toast at the bottom-left of the window reads "Sorted view is on — right-click → Sort → Manual to rearrange by hand."
    And no PUT "/api/order" and no POST "/api/files/rename" were sent

  Scenario: Moving into a folder still works while sorted
    Given the "Name (A → Z)" view is active
    When I drag "alpha.md" onto the "work" row
    Then POST "/api/files/rename" with {"oldPath":"alpha.md","newPath":"work/alpha.md"} returns 200

  Scenario: The column explorer also blocks reorders while sorted
    Given the "Name (A → Z)" view is active and I clicked the header button titled "Folder view"
    When I drag one root row onto another root row
    Then the same bottom-left sort-lock toast appears

  Scenario: Save this order commits the sorted view and returns to Manual
    Given the "Name (Z → A)" view is active
    When I click the SortBadge and choose "Save this order"
    Then exactly one PUT "/api/order" was sent with body {"folders":[{"folderPath":"","order":["work","gamma.md","beta.md","alpha.md"]},{"folderPath":"work","order":["plan.md"]}]}
    And a bottom-left toast reads "Saved as the vault's order — back to Manual."
    And localStorage "tree-sort-mode" is "manual" and the SortBadge title is "Sort files"
    And the tree still shows work, gamma, beta, alpha

  Scenario: Save this order is hidden in Manual mode
    When I click the SortBadge
    Then the picker lists the five modes with a check next to "Manual (custom order)"
    And it does not offer "Save this order"

  Scenario: Save this order on an empty vault does nothing
    Given the vault is empty and the "Name (A → Z)" view is active
    When I click the SortBadge and choose "Save this order"
    Then a toast reads "Nothing to save — the vault is empty." and no PUT "/api/order" was sent

  Scenario: A failed Save this order reports the server's error and stays sorted
    Given the "Name (A → Z)" view is active
    And route PUT "/api/order" responds 500 {"error":"boom"}
    When I click the SortBadge and choose "Save this order"
    Then a bottom-left toast reads "Couldn't save the order: boom"
    And localStorage "tree-sort-mode" is still "name-asc"

  Scenario: Folders sort by their newest descendant in the modified views
    Given "work/plan.md" was modified after "alpha.md", "beta.md" and "gamma.md"
    When I choose "Modified (newest first)"
    Then "work" is the first root row
    When I choose "Modified (oldest first)"
    Then "work" is the last root row
    # Folder nodes carry no mtime of their own (lib/treeSort.ts)

  Scenario: Sorting does not reorder the Pinned section
    Given "gamma.md" and "alpha.md" are pinned in that order
    When I choose "Name (A → Z)"
    Then the "Pinned" section still lists "gamma" above "alpha"

  Scenario: Pressing Escape closes the sort picker without changing the mode
    When I click the SortBadge and press Escape
    Then the picker is gone and localStorage "tree-sort-mode" is unchanged

  Scenario: Choosing a mode closes the picker
    When I click the SortBadge and choose "Name (A → Z)"
    Then the picker closes and the badge title starts with "Sorted view: Name (A → Z)"

  Scenario: The context menu also reaches the sort picker
    When I right-click empty tree space and click the "Sort" row
    Then the "Sort files" picker is shown

  # ---------- tree interactions ----------

  Scenario: Collapse and expand a folder; the state is remembered
    Then "work" is expanded by default and "plan.md" is visible
    When I click the "work" row
    Then "plan.md" is hidden and localStorage "folder-expanded:work" is "false"
    When I reload
    Then "work" is still collapsed

  Scenario: Expand All / Collapse All from the root context menu
    Given "work/deep/x.md" exists and every folder is collapsed
    When I right-click EMPTY tree space (not a row) and choose "Expand All"
    Then "work" and "work/deep" are expanded
    When I choose "Collapse All" from the same menu
    Then all folders are collapsed
    # These items are not in a folder row's menu

  Scenario: Column explorer view
    When I click the header button titled "Folder view"
    Then localStorage "explorerExpanded" is "true" and columns are shown
    When I click the "work" row
    Then the next column lists "plan.md"
    When I click the button titled "Collapse folder view"
    Then the normal tree returns

  @plain-only
  Scenario: Refresh button picks up files written behind the app's back
    Given I write "<vault>/outside.md" directly on disk
    When I click button[title="Refresh file tree"] (text "Refresh")
    Then the "outside.md" row appears
    # The server tree cache is only invalidated by app writes; Refresh calls GET /api/files

  Scenario: Toggle sidebar with Ctrl+\
    When I press Ctrl+\ (or click the header button titled "Toggle sidebar (Ctrl+\)")
    Then the sidebar is hidden
    When I press it again
    Then it is shown

  Scenario: Folder-view button toggles and the choice persists
    When I click the header button titled "Folder view"
    Then the header of the columns view reads "Files" and offers buttons titled "Collapse folder view" and "Refresh file tree"
    When I reload
    Then the columns view is still shown (localStorage "explorerExpanded" is "true")
    When I click "Collapse folder view"
    Then localStorage "explorerExpanded" is "false" and the normal tree returns

  Scenario: Column explorer drills into folders and opens a note on a leaf click
    Given a folder "work/deep" containing "x.md"
    When I open the column view and click "work", then "deep", then "x"
    Then three columns are shown (root, work, deep) and "x.md" opens in the editor
    When I click "alpha" in the root column
    Then the deeper columns are replaced (only the root column and no child column remain)

  Scenario: Column widths are draggable, clamped and remembered
    Given the column view is shown
    When I drag the divider on the right of the root column 100 px to the right
    Then the root column is wider and localStorage "explorerColumnWidths" holds its width
    When I drag it far left and then far right
    Then the width never goes below 200 px or above 700 px
    # DEFAULT_WIDTH 300 px (hooks/useColumnResize.ts)

  Scenario: The sidebar width is draggable and remembered per view mode
    When I drag the sidebar's right edge 80 px to the right
    Then the sidebar is wider and localStorage "sidebarWidth" holds the new width
    When I switch to the column view and resize the sidebar
    Then localStorage "sidebarWidthFolderView" holds that width and "sidebarWidth" is unchanged
    # Default 240 px

  Scenario: Context menu works on a column row
    Given the column view is shown
    When I hover the "alpha" row and click its button titled "More actions"
    Then the same file context menu as in the tree is shown ("Pin to top", "Download", "Rename", "Delete", ...)

  Scenario: Multi-select with Ctrl-click also works in the column view
    Given the column view is shown
    When I click "alpha" and Ctrl-click "gamma" and right-click "gamma" and choose "Delete"
    Then both are deleted ("alpha.md deleted successfully", "gamma.md deleted successfully")

  Scenario: A long-press on a touch device opens the menu; it never starts a drag outside move mode
    Given a 390x844 viewport with touch enabled
    When I press and hold "alpha.md" for 700 ms and then move the finger 80 px over "work"
    Then the context menu opened at 500 ms and no POST "/api/files/rename" is sent
    # FileTree's TouchSensor delay is 10 000 000 ms outside move mode (only 140 ms in move mode); AGENTS.md's
    # "600ms long-press activates drag" is out of date. Moves on touch go through "Move…".

  Scenario: Cancel and "To top level" in the move banner
    Given a 390x844 viewport with touch enabled and "work/plan.md" exists
    When I long-press "work/plan.md", choose "Move…" and tap "To top level"
    Then "<vault>/plan.md" exists and the banner is gone
    When I long-press "alpha.md", choose "Move…" and tap "Cancel"
    Then the banner is gone and "alpha.md" has not moved

  Scenario: Mobile long-press opens the context menu
    Given a 390x844 viewport with touch enabled
    When I long-press the "alpha.md" row for 700 ms
    Then the context menu opens and includes "Move…"
    # Long-press delay is 500 ms (TreeNode.tsx); "Move…" is hidden at desktop width

  Scenario: Mobile move uses "Move…" then tap a folder, not a plain drag
    Given a 390x844 viewport with touch enabled
    When I touch-drag "alpha.md" without long-pressing
    Then nothing moves
    When I long-press "alpha.md", choose "Move…" and tap the "work" row
    Then "<vault>/work/alpha.md" exists
    And while in move mode a banner showed "Moving alpha" with "Cancel" and "To top level"

  # ---------- keyboard shortcuts (hooks/useAppShellCore.ts; Cmd works like Ctrl on macOS) ----------

  Scenario: Ctrl+S saves the open note even when focus is in the sidebar
    Given "alpha.md" is open with unsaved changes and focus is on the "beta.md" tree row
    When I press Ctrl+S
    Then PUT "/api/files" for "alpha.md" returns 200 and the browser's own "Save page" dialog did not open

  Scenario: Ctrl+S with nothing open and nothing dirty is harmless
    Given no note is open
    When I press Ctrl+S
    Then no request to "/api/files" is sent

  Scenario: Ctrl+P is captured by the app
    When I press Ctrl+P
    Then the app's search dialog opens and the browser's print dialog does not

  Scenario: Pressing Ctrl+P again while search is open keeps one dialog
    Given the search dialog is open
    When I press Ctrl+P
    Then exactly one search dialog is shown

  Scenario: Escape closes the search dialog and the Settings drawer
    Given the Settings drawer is open
    When I press Escape
    Then the drawer closes
    When I open search and press Escape
    Then the search dialog closes

  Scenario: Escape closes the Help dialog
    Given the Help dialog is open (header button "Help & shortcuts")
    When I press Escape
    Then the dialog is gone

  Scenario: Ctrl+\ toggles the sidebar even while typing in the editor
    Given focus is inside .ProseMirror
    When I press Ctrl+\
    Then the sidebar is hidden and no text was typed into the note

  # ---------- search (UI content search uses the local IndexedDB cache, not /api/search) ----------

  @smoke
  Scenario: Quick open by filename with Ctrl+P
    When I press Ctrl+P and type "gam"
    Then the first result is "gamma.md"
    When I press Enter
    Then "gamma.md" opens and the dialog closes

  Scenario: Content search from quick open using ":"
    Given "alpha.md" contains the line "unique-token-77" and the first sync has finished (wait up to 35 s)
    When I press Ctrl+P and type ":unique-token-77"
    Then the mode button reads "content", the input holds "unique-token-77"
    And "alpha.md" is listed with a line "L<n>: unique-token-77"

  Scenario: Ctrl+Shift+F opens straight into content search
    When I press Ctrl+Shift+F
    Then the input placeholder is "Search content…"

  Scenario: Escape closes search
    Given the search dialog is open
    When I press Escape
    Then the dialog is gone

  Scenario: The search input is focused on open
    When I press Ctrl+P
    Then document.activeElement is the input with placeholder "Search files… (: for content search)"

  Scenario: Arrow keys move the highlighted result and Enter opens it
    When I press Ctrl+P and type "a" (matches alpha, beta, gamma, work/plan)
    Then the first result row has the highlighted background
    When I press ArrowDown twice and then ArrowUp once
    Then the second result row is highlighted
    When I press Enter
    Then that note opens and the dialog closes

  Scenario: The highlight stops at the first and last result
    When I press Ctrl+P and type "a"
    And I press ArrowUp
    Then the first result is still highlighted
    When I press ArrowDown ten times
    Then the last result is highlighted and no error occurs

  Scenario: Enter with no results does nothing
    When I press Ctrl+P, type "zzzzzz-nothing" and press Enter
    Then the dialog stays open and "No results" is shown

  Scenario: The highlight resets to the first result when the results change
    Given I pressed ArrowDown once after typing "a"
    When I type one more character ("al")
    Then the first result is highlighted again

  Scenario: Clicking a filename result opens it
    When I press Ctrl+P, type "beta" and click the "beta.md" row
    Then "beta.md" opens and the dialog closes

  Scenario: Clicking the dark backdrop closes search, clicking inside does not
    Given the search dialog is open
    When I click the results area or the input
    Then the dialog stays open
    When I click the dimmed area outside the dialog
    Then the dialog is gone

  Scenario: Filename results show the full path with the query highlighted
    When I press Ctrl+P and type "plan"
    Then a result reads "work/plan.md" with "plan" wrapped in a <mark> element

  Scenario: Filename matching only searches paths, not content
    Given "alpha.md" contains the line "unique-token-77"
    When I press Ctrl+P and type "unique-token-77"
    Then "No results" is shown

  Scenario: The mode button toggles between filename and content
    When I press Ctrl+P and click the mode button "filename"
    Then the button reads "content" and the placeholder is "Search content…"
    When I click it again
    Then the button reads "filename" and the placeholder is "Search files… (: for content search)"

  Scenario: A leading ":" only switches mode from filename mode
    When I press Ctrl+Shift+F (content mode) and type ":x"
    Then the input holds ":x" literally and the mode is still "content"
    # handleQueryChange only strips ":" when mode === 'filename'

  Scenario: Search is debounced
    When I press Ctrl+P and type "alp" quickly
    Then no results are shown for the first ~300 ms, then "alpha.md" appears
    When I clear the input
    Then the result list is emptied (no "No results" text, since the query is blank)

  Scenario: Content results show line numbers, two matching lines and a "+N more" footer
    Given "alpha.md" has the lines "tok one", "tok two", "tok three" (lines 1-3) and the first sync has finished
    When I press Ctrl+Shift+F and type "tok"
    Then "alpha.md" lists "L1: tok one" and "L2: tok two"
    And "+1 more" is shown and "tok three" is not
    And the matching text is wrapped in <mark>

  Scenario: A content-mode result for a filename-only match has no line label
    Given no note body contains "gamma" but "gamma.md" exists
    When I press Ctrl+Shift+F and type "gamma"
    Then "gamma.md" is listed with a line showing "gamma.md" and no "L<n>:" prefix
    # noteCache.searchNotes adds {line:0,text:path} only when the file name matches and no body line did

  Scenario: Content search sees only notes already in the local cache
    Given "<vault>/outside.md" with "fresh-token-1" was written directly on disk and no sync has run since
    When I press Ctrl+Shift+F and type "fresh-token-1"
    Then "No results" is shown
    When I force a sync, click button[title="Refresh file tree"] and repeat the search
    Then "outside.md" is listed

  Scenario: The header Search button opens quick open
    When I click the header button titled "Search (Ctrl+P)"
    Then the search dialog opens in filename mode

  @login-password
  Scenario: Content search in an encrypted vault decrypts one note at a time and skips what it cannot decrypt
    # Detailed encrypted cases (client-side search, no /api/search call) live in 02-notes-and-attachments.feature
    Given the password account with "alpha.md" containing "unique-token-77", unlocked, first sync finished
    When I press Ctrl+Shift+F and type "unique-token-77"
    Then "alpha.md" is listed and no request to "/api/search" was made

  Scenario: No results
    When I press Ctrl+P and type "zzzzzz-nothing"
    Then "No results" is shown

  Scenario: Filename search is fuzzy and case-insensitive
    When I press Ctrl+P and type "ALPHA"
    Then "alpha.md" is listed
    When I clear it and type "wkpl"
    Then "work/plan.md" is listed

  Scenario: Content search works offline from the local cache
    Given "alpha.md" contains "unique-token-77" and the first sync has finished and the browser context is set offline
    When I press Ctrl+Shift+F and type "unique-token-77"
    Then "alpha.md" is still listed

  @api @plain-only
  Scenario: Server search endpoint on a plain vault
    Given "alpha.md" contains the line "unique-token-77"
    When I GET "/api/search?q=UNIQUE-token-77"
    Then the response is 200 and results contain {"path":"alpha.md","matches":[{"line":<n>,"text":"unique-token-77"}]}
    When I GET "/api/search?q=gamma" (the body of gamma.md does not contain "gamma")
    Then results include {"path":"gamma.md","matches":[{"line":0,"text":"gamma.md"}]} (filename-only match)
    When I GET "/api/search?q="
    Then the response is {"results":[]}

  @api
  Scenario: Server search is refused once the account has a vault
    Given an account that has "<vault>/.vault.json" (any enrollment state)
    When I GET "/api/search?q=x"
    Then the response is 409 with {"error":"vault-encrypted"}
