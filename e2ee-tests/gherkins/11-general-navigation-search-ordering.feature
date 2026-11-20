@ui @general
Feature: Sidebar, pinning, ordering, search and quick open

  Background:
    Given an unlocked editor with notes "alpha.md", "beta.md", "gamma.md" and a folder "work" containing "plan.md"

  # ---------- pin ----------

  @smoke
  Scenario: Pin a note to the top
    When I right-click "gamma.md" and choose "Pin to top"
    Then "gamma.md" appears in the PINNED section at the top of the sidebar with a pin icon
    And the menu now offers "Unpin"

  Scenario: Pins survive a reload
    Given "gamma.md" is pinned
    When I reload and unlock
    Then "gamma.md" is still in the PINNED section

  Scenario: Unpin
    When I choose "Unpin" on a pinned note
    Then it returns to its normal position

  Scenario: Pin a folder
    When I pin "work"
    Then "work" appears in the PINNED section

  Scenario: Pins sync across devices
    Given I pin "gamma.md" on device A
    Then device B shows it pinned after refresh
    # stored in .app-state.json

  # ---------- recent ----------

  Scenario: Recently opened notes are tracked
    When I open "alpha.md" then "beta.md"
    Then the recent list shows "beta.md" before "alpha.md"

  Scenario: Recent notes persist across devices
    Then another browser sees the same recent list

  # ---------- ordering & sort ----------

  Scenario: Drag to reorder within a folder
    When I drag "gamma.md" above "alpha.md"
    Then the order persists after reload

  Scenario Outline: Local sort modes
    When I choose sort "<mode>"
    Then siblings are ordered "<order>"
    And the SortBadge shows "<badge>"

    Examples:
      | mode            | order           | badge  |
      | Name A→Z        | alpha,beta,gamma | A → Z  |
      | Name Z→A        | gamma,beta,alpha | Z → A  |
      | Modified newest | most recent first | Newest |
      | Modified oldest | oldest first     | Oldest |

  Scenario: Sort is local to this device
    Given I selected a name sort
    Then localStorage "tree-sort-mode" is set
    And ".app-state.json" ordering is unchanged
    And another browser still shows Manual order

  Scenario: Reordering is blocked while sorted
    Given a sorted view is active
    When I drag one note above another
    Then a bottom-left toast explains the order is locked

  Scenario: Moving into a folder still works while sorted
    When I drag "alpha.md" into "work"
    Then it moves

  Scenario: Save this order commits the sorted view
    Given a name sort is active
    When I click "Save this order"
    Then the view returns to Manual with that order
    And one batch "PUT /api/order" request was sent

  Scenario: Save this order is hidden in Manual mode
    Then the picker does not offer it

  # ---------- tree interactions ----------

  Scenario: Expand and collapse folders
    When I click "work"
    Then its children show
    And reloading remembers it as expanded

  Scenario: Expand all / Collapse all
    When I choose "Expand all" from a folder's context menu
    Then every nested folder is open
    When I choose "Collapse all"
    Then all are closed

  Scenario: Column explorer view
    When I switch to the column (Miller) view
    Then selecting a folder opens its children in the next column

  Scenario: Refresh button
    Given a note is added on disk behind the app's back
    When I click the refresh button
    Then the note appears

  Scenario: Toggle sidebar with Ctrl+\
    When I press Ctrl+\
    Then the sidebar hides
    When I press it again
    Then it shows

  Scenario: Mobile long-press opens the context menu
    Given a mobile viewport with touch input
    When I long-press a note for 600 ms
    Then the context menu opens

  Scenario: Mobile drag requires a long-press
    When I touch-drag a note quickly
    Then the list scrolls and nothing moves

  # ---------- search ----------

  @smoke
  Scenario: Quick open by filename with Ctrl+P
    When I press Ctrl+P and type "gam"
    Then "gamma.md" is the top result
    When I press Enter
    Then it opens

  Scenario: Content search from quick open using ":"
    Given "alpha.md" contains "unique-token-77"
    When I press Ctrl+P and type ":unique-token-77"
    Then "alpha.md" is listed with the matching line

  Scenario: Ctrl+Shift+F jumps straight to content search
    When I press Ctrl+Shift+F
    Then the content-search mode is active

  Scenario: Escape closes search
    When I press Escape
    Then the dialog closes

  Scenario: No results
    When I search for "zzzzzz-nothing"
    Then a "no results" state is shown

  Scenario: Search is case-insensitive
    When I search for "ALPHA"
    Then "alpha.md" is found

  Scenario: Search works offline from the local cache
    Given the browser is offline
    When I search for "unique-token-77"
    Then results still appear

  @api
  Scenario: Server search endpoint on a plain vault
    When I GET "/api/search?q=unique-token-77"
    Then the response lists "alpha.md" with line numbers
