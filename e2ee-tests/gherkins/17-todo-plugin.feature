# The Todo plugin: a board of post-it cards over notes in Todos/, edited in place; the CLI's
# `tinkernote todo` and the MCP todo tools over the same notes.
# Source: components/plugins/todo/{todoPlugin,TodoBoard,TodoCard,TodoOptions,todoModel,todoView}.ts(x),
#         connected-lib/src/{todo,todoVault}.ts, cli/todo.ts, cli/mcp/todoTools.ts,
#         lib/plugins/notes.ts + components/plugins/notesHost.ts (ctx.notes),
#         components/layout/{MobileNavBar,AppShellMobile,Breadcrumb}.tsx, hooks/useAppShellCore.ts (note opener)
# Unit coverage: connected-lib/todo.test.ts, components/plugins/todo/todoModel.test.ts,
#                lib/plugins/notes.test.ts, cli/todo.test.ts, cli/mcp/server.test.ts
# Executed check: e2ee-tests/web-todo.mjs (Playwright, a throwaway server on port 3097; desktop + 390px phone).
#
# ACCOUNT: the password account (encrypted from birth) unless a scenario says otherwise.
# TERMS:
#   the board ........... the Todos page: the ribbon button "Todos" (`[data-ribbon-item="todo.board"]`) on
#                         desktop, the bottom bar's "Todos" on a phone. `data-testid="todo-board"`.
#   a card .............. `[data-testid="todo-card"]`; its accessible name is "<title>[, <due label>][, done]".
#   the open card ....... the card with focus, `[data-testid="todo-card"][data-expanded="true"]`.
#   quick add ........... the input with placeholder 'Add a todo: "Pay rent fri 5pm #home !1"' (desktop), or
#                         the + button (`todo-fab`, "Add a todo") then the same input in a sheet (phone).
#   <todos> ............. `<vault>/Todos/`, each todo a note named `t-<6 base32>.md`.
#   phone ............... a 390x844 touch context. For Back, run it as the installed app: the Back guard
#                         (hooks/useMobileBackButton.ts) only runs in `display-mode: standalone`
#                         (web-todo.mjs stubs `matchMedia` for that).

Feature: Todos

  Background:
    Given I am signed in at "/editor" as the password account
    And <todos> is empty

  # ---------- the board ----------

  @smoke @ui
  Scenario: The ribbon opens the board in the editor area
    When I click the ribbon button "Todos"
    Then the board shows "No todos yet" and the examples "Renew passport next fri #admin !1"
    And the ribbon button is drawn pressed (aria-pressed "true")
    When I press Escape
    Then the board closes and the note underneath is back

  @smoke @ui
  Scenario: Quick add understands dates, tags, priority, repeats and estimates
    Given the board is open
    When I type 'Pay rent tomorrow 5pm #home !1' into quick add
    Then the preview chips show "Tomorrow", "home" and "P1"
    When I press Enter
    Then the first card is titled "Pay rent" with the due chip "Tomorrow 17:00", a red flag and "#home"
    And quick add is empty and keeps focus, so the next todo can be typed at once

  @ui
  Scenario: Text typed while a todo is saving is not lost
    Given the board is open
    When I add "First" and immediately type "Second" into quick add
    Then quick add still holds "Second" after "First" has saved

  @ui
  Scenario: Every card is the same size and counts down to its own due date
    Given I add "Yesterday's thing yesterday", "Water plants every 3 days ~10m #garden" and "Plan holiday next week #travel"
    Then every card has the same width and height
    And the overdue card's due chip says "Yesterday" with an alarm icon
    And the summary reads "3 open · 1 overdue"

  @ui
  Scenario: The Urgency sort groups cards by how soon they are due
    Given todos due yesterday, today, tomorrow, in 4 days, in 3 weeks and one with no date
    When I choose "Urgency" in the "Sort" select
    Then the groups read "Overdue", "Today", "Tomorrow", "This week", "Later", "No date" in that order
    And inside a group a higher priority comes first

  @ui
  Scenario Outline: Other sorts
    When I choose "<sort>" in the "Sort" select
    Then the cards are in <order> order and no group headings show

    Examples:
      | sort     | order                        |
      | My order | the Todos folder's saved     |
      | Due date | earliest due first, no date last |
      | Newest   | most recently created first  |
      | Priority | High, Medium, Low, none      |

  # ---------- tags are filters ----------

  @smoke @ui
  Scenario: A tag chip filters the board, it is not a page
    Given todos tagged "#home", "#travel" and "#home #travel", and one with no tag
    When I click the chip "#home"
    Then only the two "#home" cards show and the URL is still "/editor"
    When I also click "#travel"
    Then three cards show and the toggle reads "Any of these"
    When I click "Any of these"
    Then it reads "All of these" and only the card with both tags shows
    When I click "All"
    Then every card shows

  @ui
  Scenario: Untagged and the text filter
    When I click "Untagged"
    Then only the card with no tag shows
    When I click "All" and type "holiday" into "Filter"
    Then only cards whose title, details or tags contain "holiday" show
    And with nothing matching the board says "Nothing open matches."

  @ui
  Scenario: Sort and filters are remembered on this device only
    Given I choose "Due date" and the chip "#home"
    When I reload and unlock
    Then the board opens with "Due date" and "#home" selected
    And a second browser context for the same account shows "Urgency" and "All"

  # ---------- editing in place ----------

  @smoke @ui
  Scenario: Clicking a card gives it focus; its options are inside it
    Given a todo "Renew passport"
    When I click its card
    Then that card is the open card, lifted over the cards below it (the other cards keep their place)
    And its title is a text field with the caret at its end
    And under the title are "Add details", "Add a step" and a row of options:
      | Due date | Priority | Tags | Repeat | Time it takes | Colour | Snooze | Open as note | Delete |
    And no dialog or side panel opens

  @smoke @ui
  Scenario: Title, details and steps are edited on the card and saved as I go
    Given the card "Renew passport" is open
    When I type " (EU)" at the end of the title and press Enter
    Then the caret moves to "Add details"
    When I type "Photos from the booth." and add the steps "Book appointment" and "Pay fee" with "Add a step"
    And I tick "Book appointment"
    And I press Escape
    Then the card is put down showing "Renew passport (EU)" and the step bar "1/2"
    When I open the card again
    Then the details read "Photos from the booth." and both steps are there, the first ticked

  @ui
  Scenario: Keys inside the checklist
    Given the open card has the steps "A" and "B"
    When I press Enter at the end of "A"
    Then an empty step appears between "A" and "B" with the caret in it
    When I press Backspace in the empty step
    Then it is removed and the caret goes back to "A"
    And an empty step is never written to the note

  @ui
  Scenario: Each option opens its panel inside the card
    Given the card "Pay rent" is open
    When I click "Priority" and choose "High"
    Then the Priority button reads "High" with a red flag
    When I click "Tags", type "urgent" and press Enter
    Then the Tags button reads "1" and the tag shows with a remove button
    When I click "Due date" and type "fri 5pm" then press Enter
    Then the Due date button shows the new countdown
    When I type "someday maybe" into the due text field and press Enter
    Then it says "Not a date I understand." and the date is unchanged
    When I click "Repeat" and choose "Every month"
    Then it reads "Completing it moves it to the next date instead of closing it."

  @ui
  Scenario Outline: The card is put down by
    Given the card "Pay rent" is open with unsaved text in its title
    When I <action>
    Then the card is put down, the title text is saved, and the board stays open

    Examples:
      | action                                          |
      | press Escape                                     |
      | click the board's summary line                   |
      | press Tab past the card's last control           |
      | click another card (which then becomes the open one) |

  @ui
  Scenario: Switching to another window keeps the card open
    Given the card "Pay rent" is open
    When the browser window loses focus and gets it back
    Then the card is still open

  @ui
  Scenario: A note with steps between paragraphs is edited as markdown
    Given the note of a todo has the body "- [ ] a" / "text" / "- [ ] b" written on disk
    When I open its card
    Then its body is one text field holding that markdown
    And it says "Steps and text are mixed in this note, so it is edited as markdown."

  @ui
  Scenario: Delete asks first, inside the card
    Given the card "Pay rent" is open
    When I click "Delete"
    Then the card shows "Move it to the recycle bin?" with "Cancel" and "Delete"
    When I click "Delete"
    Then the card is gone and the note is in the recycle bin

  @ui @two-clients
  Scenario: A change made elsewhere shows on an open card, except in the field being typed in
    Given browser A has the card "Pay rent" open with the caret in its details
    When browser B (or the CLI) changes its priority and its title
    Then within a sync, browser A's card shows the new title and priority
    And browser A's details keep what is being typed

  # ---------- open as note ----------

  @smoke @ui
  Scenario: Open as note shows the todo in the editor under its title
    Given the card "Renew passport (EU)" is open, with details and steps
    When I click "Open as note"
    Then the board closes and the editor shows the note
    And the note header reads "Renew passport (EU)", not its file name "t-…"
    And the line under it reads "Todo · Todos"
    And the body shows the details and the steps as a checklist

  @ui
  Scenario: A todo's header does not rename the file
    Given a todo is open in the editor
    When I click its header
    Then no rename field appears and the tooltip says "A todo: change its title on the Todo board"

  @ui
  Scenario: Editing the note in the editor shows on the board
    Given a todo is open in the editor
    When I tick one of its steps and press Ctrl+S
    And I open the board
    Then its card's step bar has moved on by one

  # ---------- done, repeat, undo, archive ----------

  @smoke @ui
  Scenario: Completing a card hides it and offers Undo
    When I click the round button on "Read a book" ("Mark as done")
    Then the card leaves the board and a message says "Done: Read a book" with "Undo"
    When I click "Undo"
    Then the card is back on the board

  @ui
  Scenario: Completing a repeating todo moves it to its next date
    Given "Water plants every 3 days"
    When I mark it done
    Then it stays on the board with a later due chip
    And the message says '"Water plants" moved to its next date'

  @ui
  Scenario: Done todos sit in a Done section, and Clear completed archives them
    Given "Read a book" is done
    When I tick "Show done" and open "Done"
    Then the Done section lists "Read a book"
    When I click "Clear completed"
    Then the message says "Moved 1 done todo to Todos/Archive"
    And the note is now in <todos>/Archive/ with the same random name

  # ---------- order ----------

  @ui
  Scenario: Dragging reorders in My order, and the order survives a reload
    Given the sort is "My order"
    When I drag the last card onto the first one
    Then it is first
    When I reload and unlock
    Then the order is the same
    And `.app-state.json` `ordering["Todos"]` lists the `t-….md` names in that order

  @ui
  Scenario: In other sorts a drag changes nothing
    Given the sort is "Urgency"
    When I drag the last card onto the first one
    Then the order is unchanged and the bottom-left message says 'Switch the sort to "My order" to rearrange todos.'

  @ui
  Scenario: An open card cannot be dragged
    Given the card "Pay rent" is open
    When I drag across its title text
    Then the text is selected and the card does not move

  # ---------- storage and privacy ----------

  @smoke @ui
  Scenario: A todo is an encrypted note with a random name
    When I add "Secret surprise party"
    Then one file `t-<6 base32>.md` exists in <todos>
    And it is an envelope, and the text "Secret" appears in no file name under <vault> and not in `.app-state.json`

  @ui @plain-only
  Scenario: On a plain account a todo is readable markdown
    When I add "Pay rent fri #home"
    Then the file has frontmatter `type: todo`, `title: Pay rent`, `status: open`, `due`, `tags: [home]`, `created`

  @ui
  Scenario: Unknown frontmatter and the body survive every change
    Given a todo note with an extra frontmatter key `source: email` and a body written on disk
    When I change its priority and tick it done on the board
    Then `source: email` and the body are unchanged on disk

  @ui
  Scenario: One unreadable todo does not hide the board
    Given one note in <todos> is an envelope from another vault
    When I open the board
    Then the other todos show
    And the message reads "A todo could not be read: Todos/<that file>"

  # ---------- the explorer ----------

  @smoke @ui
  Scenario: The Todos folder is hidden from the explorer unless the setting says otherwise
    Given at least one todo exists
    Then the file explorer has no "Todos" folder
    When I tick Settings > Todos > "Show the Todos folder in the file explorer"
    Then "Todos" shows in the explorer
    And `<vault>/.plugin-data/todo/settings.json` is an envelope
    When I untick it
    Then "Todos" is hidden again

  @ui
  Scenario: Disabling the plugin brings the folder back and removes the button
    When I disable "Todos" in the Plugins marketplace
    Then the ribbon has no "Todos" button and the explorer shows "Todos"

  # ---------- phone ----------

  @smoke @ui
  Scenario: The phone gets a bottom bar with Notes and Todos
    Given a phone
    Then the home screen has a bottom bar reading "Notes" and "Todos" and no ribbon
    When I tap "Todos"
    Then the board fills the screen as one column of full-width cards and "Todos" is marked current

  @ui
  Scenario: The + button adds from a sheet
    Given a phone on the board
    When I tap "Add a todo", type "Buy milk today #home" and press Enter
    Then the sheet closes and "Buy milk" is a card

  @ui
  Scenario: Swipe right completes, swipe left snoozes until tomorrow
    Given a phone on the board
    When I swipe the card "Buy milk" to the right
    Then it is done and "Undo" is offered
    When I swipe another card to the left
    Then it leaves the board, snoozed until tomorrow, and the summary counts "1 snoozed"

  @ui
  Scenario: On a phone the open card grows in place
    Given a phone on the board
    When I tap the card "Pay rent"
    Then it grows taller in the list, full width, with its options inside
    And swiping it does nothing while it is open

  @ui
  Scenario: Back on the phone (installed app)
    Given a phone, as the installed app, on the board with the card "Pay rent" open
    When I press Back
    Then the card is put down and the board stays
    When I open the card, tap "Open as note" and the note shows titled "Pay rent"
    And I press Back
    Then the board is back
    When I press Back again
    Then the notes home screen shows

  # ---------- CLI and MCP (same notes, same rules) ----------

  @smoke @cli
  Scenario: The CLI adds and lists todos
    When I run `todo add "Pay rent fri 5pm #home !1"`
    Then it prints the new todo with its id
    When I run `todo ls --tag home --sort urgency`
    Then the list shows "[ ] Pay rent" with its due label, "!1" and "#home"
    And the board shows the same todo after a refresh

  @cli
  Scenario Outline: CLI subcommands
    When I run `<command>`
    Then <result>

    Examples:
      | command                                  | result                                                       |
      | todo done "Pay"                           | the todo is done (a repeating one moves to its next date)    |
      | todo reopen "Pay"                         | it is open again                                             |
      | todo edit "Pay" --priority 2 --add-tag bills | its priority is 2 and its tags are home, bills            |
      | todo reorder "Pay" --top                  | the numbered order lists it first, as on the board's My order |
      | todo archive                              | done todos move to Todos/Archive/                            |
      | todo tags                                 | each tag is listed with how many open todos carry it         |
      | todo rm "Pay"                             | the note goes to the recycle bin                             |

  @cli
  Scenario: A todo is named by id, path or an unambiguous title prefix
    Given todos "Pay rent" and "Pay gas"
    When I run `todo done "Pay"`
    Then it exits 1 with '"Pay" matches 2 todos; use the id:' and lists both ids
    When I run `todo done "nothing like it"`
    Then it exits 1 with 'No todo matches "nothing like it"'

  @cli
  Scenario: Refusals
    When I run `todo done` on a todo that is already done
    Then it exits 1 with '"<title>" is already done'
    When I run `todo edit "Pay"` with no flags
    Then it exits 2 with "usage: todo edit <todo> …"
    And the MCP tool update_todo with only `todo` refuses with "Nothing to change"

  @cli
  Scenario: The CLI writes encrypted notes in an encrypted vault
    Given a `tnk_…` key linked to the vault
    When I run `todo add "Dentist tomorrow"`
    Then the new file in <todos> is an envelope with a random name

  @api
  Scenario: The MCP todo tools match the CLI
    Given the local MCP server (`tinkernote mcp`)
    Then its tools include list_todos, add_todo, update_todo, complete_todo, delete_todo, reorder_todo, archive_todos, list_todo_tags
    When I call add_todo with text "Pay rent fri #home"
    And list_todos with tags ["home"]
    Then the result holds the same todo, in the same JSON shape `tinkernote todo ls --json` prints
    And calling complete_todo twice gives the same refusal as the CLI: '"Pay rent" is already done'

  # ---------- permissions ----------

  @ui
  Scenario: A plugin without notes permissions cannot touch notes
    Given a test plugin with only the "storage" permission
    When it calls ctx.notes.list("Todos")
    Then the call fails with code "permission"
