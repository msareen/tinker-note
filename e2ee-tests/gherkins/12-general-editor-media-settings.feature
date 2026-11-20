@ui @general
Feature: Editor features, media, settings, sharing, admin and API keys

  Background:
    Given an unlocked editor with a note "doc.md" open

  # ---------- editor ----------

  Scenario Outline: Markdown toolbar formatting in Code mode
    Given Code mode
    When I select "text" and click the "<button>" toolbar button
    Then the source contains "<result>"

    Examples:
      | button | result    |
      | Bold   | **text**  |
      | Italic | *text*    |
      | Code   | `text`    |
      | Link   | [text](   |

  Scenario: GFM features render
    When I type a table, a task list and ~~strike~~ in Code mode and switch to View
    Then a table, checkboxes and strikethrough are rendered

  Scenario: Task list checkbox toggles and persists
    When I tick a task in View mode and save
    Then the source contains "- [x]"

  Scenario: Syntax-highlighted code blocks
    When I add a fenced block with language "ts"
    Then tokens are highlighted

  Scenario: Mermaid diagram renders
    When I add a "mermaid" code block with a valid graph
    Then an SVG diagram is shown

  Scenario: Tab key indents in Code mode
    When I press Tab in a list item
    Then it is indented

  Scenario: Undo and redo
    When I type, press Ctrl+Z, then Ctrl+Y
    Then the text is restored

  Scenario: Large note stays responsive
    Given a 1 MB note
    When I scroll and type
    Then input latency stays acceptable

  Scenario: AI assist dock opens
    When I click the sparkle button
    Then the AI dock appears
    # Requires AI keys; skip the actual call in CI

  # ---------- media ----------

  @smoke
  Scenario: Upload an image by drag-and-drop
    When I drop a PNG into the editor
    Then an image appears and the markdown is "![...](media://<uuid>.png)"

  Scenario: Paste an image from the clipboard
    When I paste an image
    Then it is uploaded and embedded

  Scenario: Resize an image
    When I drag the resize handle to 300px and save
    Then the markdown alt text contains "|w:300"

  Scenario: Legacy size presets migrate
    Given a note containing "![a|small](media://x.png)"
    When I open it
    Then the image renders 200px wide

  Scenario: Audio and video embeds
    When I upload an MP3 and an MP4
    Then both players render with controls

  Scenario: Media manager lists uploads
    When I open the media manager
    Then uploaded files are listed and can be deleted

  Scenario: Unsupported type is rejected
    When I upload a ".exe"
    Then an error is shown

  Scenario: HEIC photos become JPEG on a plain vault
    When I upload a .heic file
    Then the stored file is a JPEG

  Scenario: Drop a .md or .txt file imports it as a note
    When I drag "import.md" from the desktop onto the app
    Then a new note with its content is created

  Scenario: Share target receives content
    When "/share-target" is opened with shared text
    Then a note draft is created from it

  # ---------- settings ----------

  Scenario: Theme switch persists
    When I choose another theme in Settings
    Then the UI recolours and the choice survives reload

  Scenario: Font size persists
    When I increase the font size
    Then the editor text grows and persists after reload

  Scenario: Settings are device-local
    Then theme and font size are stored in localStorage only

  Scenario: Help modal lists shortcuts
    When I open Help
    Then I see Ctrl+S, Ctrl+P, Ctrl+Shift+F, Ctrl+\ and Escape

  Scenario: Sign out
    Given real auth is enabled
    When I click sign out
    Then I land on "/login" and "/editor" redirects there

  # ---------- activity log ----------

  Scenario: Recent changes shows my edits
    When I create, edit and delete a note
    Then Settings > Recent changes lists create, update and delete entries with paths only

  Scenario: Repeated saves coalesce
    When autosave PUTs the same note several times within 5 minutes
    Then one entry with a count is shown

  Scenario: Activity can be filtered by credential
    Then entries can be filtered by session vs api-key

  @api
  Scenario: Audit never records content
    When I read "GET /api/audit"
    Then no entry contains note text

  # ---------- publishing (plain vault) ----------

  Scenario: Publish to the blog
    When I choose Publish from the ⋯ menu
    Then "/blog/<slug>/<post>" shows the note
    And "/discover" lists it

  Scenario: Unpublish
    Then the post URL returns 404

  Scenario: Blog config
    When I rename the blog slug to a valid value
    Then "/blog/<new-slug>" works
    And an invalid slug like "A!" is rejected

  Scenario: Share an unlisted link
    When I choose Share
    Then "/share/<token>" renders the note without sign-in
    And the note is not listed on the blog

  Scenario: Revoke a share
    Then the link returns 404

  # ---------- API keys & CLI ----------

  Scenario: Create an API key
    When I open Manage API Keys and create one
    Then a "tnk_…" token is shown once

  Scenario: Revoke an API key
    When I revoke it
    Then CLI calls with it return 401

  @cli
  Scenario: CLI round trip on a plain vault
    When I run "tinkernote write cli.md --content hello" then "tinkernote cat cli.md"
    Then the output is "hello" (plus frontmatter)
    And "tinkernote ls" lists it
    And "tinkernote mv" and "tinkernote rm" work

  @cli
  Scenario: CLI sync detects a conflict
    Given the same note changed on both sides
    When I run "tinkernote sync <dir> --dry-run"
    Then it is listed as a conflict and nothing is overwritten

  # ---------- admin / signup ----------

  Scenario: New Google user is pending until approved
    Given a non-whitelisted email signs up
    Then they see the pending page
    When an admin approves them
    Then they can open the editor

  Scenario: Admin user management
    When I open user management as admin
    Then I can approve, reject and list users
    And a non-admin gets 403 on "/api/admin/*"

  # ---------- PWA / offline ----------

  Scenario: App shell loads offline after first visit
    Given I visited once online
    When I go offline and reload
    Then the shell loads and cached notes open

  Scenario: Offline indicator
    When the network drops
    Then the indicator shows offline and returns to online afterwards

  Scenario: Offline structural changes replay in order
    Given offline, I create a folder, a note in it, then rename the note
    When online returns
    Then the server reflects all three in order

  Scenario: Conflicting edit offers a dialog
    Given the same note is edited on two devices
    Then a conflict dialog lets me pick a version
