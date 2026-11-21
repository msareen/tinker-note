# Covers: components/Sidebar/{FileTree,TreeNode,ContextMenu,SortBadge,ColumnExplorer,ColumnRow}.tsx,
#   store/{sortStore,toastStore,recentsStore,explorerStore}.ts, lib/treeSort.ts, lib/treeMove.ts,
#   app/api/order/route.ts (+ pin/), lib/orderStore.ts, lib/appState.ts, app/api/app-state/recents/,
#   components/SearchModal.tsx, hooks/useSearch.ts, lib/noteCache.ts#searchNotes, app/api/search/route.ts,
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
