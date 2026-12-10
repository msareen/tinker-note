# Phase 8 — Desktop Local mode: edit .md/.html files on disk with no account, no vault, no server.
# Source: desktop/src/main/local/*, desktop/src/renderer/local/*, desktop/e2e/local.mjs (Playwright _electron)
# Unit coverage: desktop/src/main/local/local.test.ts (grants, path safety, LocalFs, argv, recents, session)
# Target: desktop-local (Electron). OS-level association (double-click in Explorer/Finder) is @manual.

Feature: Desktop Local mode

  @smoke @desktop
  Scenario: The app starts in Local mode
    Given no server is configured
    When I launch the app with nothing to open
    Then it opens the last-used folder, or creates "Documents/Tinker Notes" with a Welcome note
    And no server screen is shown

  @desktop
  Scenario: Connecting is a choice, and the default server is tinkernote.in
    When I choose File > Connect to a Server…
    Then the Connect screen is prefilled with https://tinkernote.in
    When I change "Default server" in Settings > Desktop to my own server
    Then the Connect screen offers that address, and an insecure remote http address is refused
    And "Back to my local notes" returns to the notes folder

  @desktop
  Scenario Outline: Command-line options mirror the settings
    When I launch the app with "<flags>"
    Then <result>
    Examples:
      | flags                          | result                                                         |
      | --notes-dir <folder> --local   | that folder is the notes folder for this run and is not saved  |
      | --server=<url>                 | the app connects to that server and remembers it               |
      | --server=ftp://nope            | the flag is ignored                                            |

  @smoke @desktop
  Scenario: A file passed on the command line opens straight into the editor
    When I launch the app with a path to "a.md"
    Then there is no sign-in, setup or vault screen and "a.md" is in the editor
    And the window title is "a.md — Tinker Note"
    And the sidebar lists only "a.md" (single-file mode)

  @desktop
  Scenario: No network, no account
    When I use Local mode (open, edit, save, rename)
    Then no request leaves app:// and no request is made to /api/*
    And the file on disk is plain Markdown, never an envelope

  @smoke @desktop
  Scenario: Save writes the file in place, atomically, keeping frontmatter byte-for-byte
    Given "a.md" has YAML frontmatter
    When I type in the editor and press Ctrl+S
    Then the file on disk has my text and the original frontmatter, unchanged
    And "a.md.bak" holds the original content (first save of the session only)
    And no ".tmp" file is left next to it

  @desktop
  Scenario: External edit, tab clean
    When another program changes "a.md" while I have no unsaved edits
    Then the editor shows the new text without asking

  @desktop
  Scenario: External edit, tab dirty (local dirty beats disk)
    Given I have unsaved edits in "a.md"
    When another program changes "a.md"
    Then I see "Edit conflict detected" and my text is not overwritten
    And "Keep mine" leaves my unsaved text in the editor

  @desktop @security
  Scenario Outline: The renderer cannot reach files it was not given
    When the page asks the main process to read "<path>"
    Then the call is refused and nothing outside the opened location is read or written
    Examples:
      | path                |
      | ../secret.md        |
      | C:/secret.md        |
      | //server/share/x.md |
      | CON                 |
      | a.md:stream         |

  @desktop @security
  Scenario: A junction or symlink inside the folder cannot be used to escape it
    Given the opened folder contains a link to a folder outside it
    Then the link is not listed and reading or writing through it is refused

  @desktop
  Scenario: Folder mode
    When I launch the app with a folder path
    Then the tree shows notes and folders but not hidden entries, .bak or .txt files
    And I can rename (in-page prompt; Electron has no window.prompt), move, copy and delete (to the OS trash)
    And an .html file opens in the sandboxed HTML viewer
    And an image referenced as ![](dot.png) next to the note renders

  @desktop
  Scenario: Opening another file while the app is running (single instance)
    Given the app is open on "a.md" with unsaved edits
    When I launch the app again with "other.md"
    Then a native "Unsaved changes" prompt appears; Stay keeps my editor and access to "a.md"
    And Leave opens "other.md" in the same window

  @desktop
  Scenario: Window close with unsaved edits asks first
    Given I have unsaved edits
    When I close the window
    Then I am asked "Leave without saving them?"

  @desktop
  Scenario: Recents
    When I open several files and folders
    Then Settings → Local files lists them most recent first (max 12), and "Clear recent" empties the list

  @manual
  Scenario: Double-click a .md file in the OS
    Then it opens in a running or new window (Windows argv, macOS open-file, Linux .desktop entry)

  @pending
  Scenario: Pasting an image saves it next to the note with a relative link
    # Not built: no shared seam yet for inserting a relative link from a host paste handler.

  @pending
  Scenario: Full-text search over the opened folder
    # Not built: Local mode search only covers notes already opened (IndexedDB cache).

  @pending
  Scenario: Images in a note inside a sub-folder, relative to that note
    # Not built: relative URLs resolve against the app origin, i.e. the opened folder's root.
