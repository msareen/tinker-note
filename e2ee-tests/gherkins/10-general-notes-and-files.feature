@ui @general
Feature: Core note and file management (no encryption involved)
  These run on a plain vault AND again on an unlocked encrypted vault.
  Tag a run with @plain or @encrypted; behaviour must be identical.

  Background:
    Given an unlocked editor with an empty vault

  # ---------- creating ----------

  @smoke
  Scenario: Create a note
    When I click "New Note" in the sidebar
    Then a note "new-note" appears at the top of the tree and opens in a tab
    # No naming prompt by design: the file is renamed to a slug of its first line on first save
    When I type "My first note" and press Ctrl+S
    Then the file on disk is "my-first-note.md"

  Scenario: New notes land at the top, not alphabetically
    Given notes "a.md" and "b.md" exist
    When I create "z.md"
    Then "z.md" is listed first

  Scenario: Create a note inside a folder via the context menu
    Given a folder "work"
    When I right-click "work" and choose "New file" named "plan.md"
    Then "work/plan.md" exists

  Scenario: Create a folder
    When I create a folder "work"
    Then "work" appears in the tree

  Scenario: Duplicate title gets a free name
    Given "my-first-note.md" exists
    When I save another new note whose first line is "My first note"
    Then neither note is overwritten

  Scenario: Name without .md gets the extension
    When I rename a note to "plain" via the title
    Then the file on disk is "plain.md"

  Scenario: Illegal names are refused
    When I rename a note to "../evil"
    Then nothing is written outside the vault

  Scenario: New notes receive date and source frontmatter
    When I create "meta.md" with a body and save
    Then Code view shows "date:" and "source:" frontmatter
    And View mode hides the frontmatter

  # ---------- opening, tabs ----------

  @smoke
  Scenario: Open, edit and save with Ctrl+S
    Given "first.md" exists
    When I open it, type "hello world", and press Ctrl+S
    Then the tab shows no unsaved marker
    And reloading the page still shows "hello world"

  Scenario: Unsaved marker appears while editing
    When I type in an open note
    Then the tab shows an unsaved indicator

  Scenario: Multiple tabs
    When I open "a.md" and "b.md"
    Then two tabs exist and the active one matches the URL
    When I close the active tab
    Then the other tab becomes active

  Scenario: Per-note URLs do not exist
    When I navigate directly to "/editor/work/plan.md"
    Then the response is 404 (the active note is kept in sessionStorage, not the URL)

  Scenario: The URL stays on /editor
    When I open, create, rename and move notes
    Then the path stays "/editor"

  Scenario: Closing a dirty tab
    Given a tab with unsaved changes
    When I close it
    Then I am warned or the changes are saved first

  # ---------- view modes ----------

  Scenario: Toggle between View and Code mode
    When I switch to Code mode
    Then raw markdown including frontmatter is visible
    When I switch back to View mode
    Then rendered markdown is shown without frontmatter

  Scenario: Last view mode is remembered
    Given I chose Code mode
    When I reload
    Then Code mode is active

  Scenario: Frontmatter survives a round trip
    Given a note with custom frontmatter "tags: [x]"
    When I edit the body in View mode and save
    Then the frontmatter is unchanged

  # ---------- autosave ----------

  Scenario: Autosave after 30 seconds
    When I type and wait 35 seconds without pressing save
    Then the note is saved on the server

  Scenario: Silent 60-second save for dirty tabs
    Given a dirty tab in a note I am not typing in
    When 60 seconds pass
    Then it is saved

  # ---------- rename / move / copy / delete ----------

  @smoke
  Scenario: Rename by clicking the title
    When I click the note title, enter "renamed" and confirm
    Then the tree and tab show "renamed"
    And the old name is gone

  Scenario: Rename via the context menu
    When I right-click "a.md" and choose Rename to "c.md"
    Then "c.md" exists

  Scenario: Rename collision never overwrites
    Given "a.md" and "b.md" exist
    When I rename "a.md" to "b.md"
    Then an error toast says the name already exists
    And both notes keep their content

  Scenario: A typed .md suffix is not doubled
    When I rename a note to "name.md" via the title
    Then the file on disk is "name.md", not "name.md.md"

  @api
  Scenario: Rename onto an existing note returns 409
    When I POST "/api/files/rename" onto an existing path
    Then the response is 409 and the destination is unchanged

  Scenario: Drag a note onto a folder
    When I drag "a.md" onto "work" using real mouse steps (see the 02 runner note)
    Then "work/a.md" exists on disk and open tabs update their path

  Scenario: Cannot drop a folder into its own descendant
    When I drag "work" onto "work/sub"
    Then nothing moves

  Scenario: Drag to the same location is a no-op
    When I drag "a.md" onto its current folder
    Then nothing changes

  @smoke
  Scenario: Delete a note moves it to the recycle bin
    When I choose Delete from the note's ⋯ menu
    # No confirmation dialog today; the note stays recoverable from the recycle bin
    Then it disappears from the tree
    And it is listed in the recycle bin

  Scenario: Folder delete is allowed only when empty
    Given folder "work" contains a note
    When I try to delete "work"
    Then it is refused
    When "work" is emptied and deleted
    Then it is gone

  Scenario: Copy note to clipboard
    When I choose "Copy to clipboard" from the ⋯ menu
    Then the clipboard holds the note's markdown

  Scenario: Close tab from the ⋯ menu
    When I choose "Close tab"
    Then the tab closes and the note remains

  # ---------- recycle bin ----------

  Scenario: Restore from the recycle bin
    Given "a.md" is in the bin
    When I restore it
    Then "a.md" is back in its original folder

  Scenario: Restore when the name is taken
    Given "a.md" is in the bin and a new "a.md" exists
    When I restore it
    Then it comes back as "a (restored 1).md"

  Scenario: Permanently delete one entry
    When I purge a bin entry
    Then it is gone for good

  Scenario: Empty the recycle bin
    When I empty the bin
    Then it lists nothing

  Scenario: Recycled notes keep their folder
    Given "work/a.md" was deleted
    When I restore it
    Then "work/a.md" exists again and "work" is recreated if missing
