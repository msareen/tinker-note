# Phase 10 — HTML notes: file-type registry, sandboxed viewer, source mode, inline editing.
# Source: lib/fileTypes.ts, lib/html/{parseSource,eligibility,patch,renderCopy,mediaResolve}.ts,
#         components/Editor/HtmlPane.tsx, components/layout/NoteMenu.tsx, store/editorStore.ts
# Unit coverage: lib/html/*.test.ts (28-document corpus in lib/html/__corpus__/)
# Run on a plain account (@plain-only): put the corpus files in <vault> on disk, then reload.

Feature: HTML notes

  Background:
    Given I am signed in to a plain account
    And "article.html" (corpus 02) and "scripted.html" (corpus 06) are in my vault folder on disk

  @smoke @ui
  Scenario: HTML files appear in the tree without their extension
    Then the tree lists "article" and "scripted" next to Markdown notes

  @smoke @ui
  Scenario: An HTML note renders in a frame with no script permission
    When I open "article"
    Then the frame "html-frame" shows the heading "On Writing Small Programs"
    And the frame's sandbox attribute is the empty string

  @ui
  Scenario Outline: The mode menu offers Rendered, Edit and Source for HTML notes only
    When I open the note menu on an HTML note
    Then I see "Rendered", "Edit" and "Source" and not "View" or "Code"
    When I open the note menu on a Markdown note
    Then I see "View" and "Code"

  @smoke @ui
  Scenario: Inline edit changes only the edited text on disk
    Given I switch "article" to Edit
    When I click at the end of "Thanks for reading." and type " Edited & <ok>."
    And I press Ctrl+S inside the page
    Then the file on disk differs from the original by exactly one line
    And that line is "<p>Thanks for reading. Edited &amp; &lt;ok&gt;.</p>"
    And the doctype, head, style, comments, entities and whitespace are byte-identical

  @ui
  Scenario: Editing without typing leaves the file byte-identical
    Given I switch "article" to Edit and then back to Rendered
    Then the file on disk is unchanged and the tab is not marked dirty

  @ui
  Scenario: A page with scripts or event handlers is refused for inline editing
    When I open "scripted" and choose Edit
    Then I see "This page contains <script>, so it can only be edited as source."
    And the frame is still sandboxed with no permissions
    And choosing Source shows the raw HTML in the code editor and saving works

  @ui
  Scenario: Source mode highlights HTML and saves like any note
    When I switch "article" to Source and change the <title>
    And I press Ctrl+S
    Then only the <title> line differs on disk

  @ui
  Scenario: The chosen HTML mode is remembered separately from the Markdown view mode
    Given I choose Source for an HTML note
    When I reload and open a Markdown note
    Then the Markdown note opens in its own last view mode
    And opening an HTML note again opens it in Source ("viewMode-html" in localStorage)

  @security @ui
  Scenario: Hostile documents cannot reach the app or the network
    Given a page with <script>, onerror/onload handlers, javascript: links, <base>, meta refresh,
          <form action>, <iframe>, an svg <script> and CSS @import/url() to a canary host
    When it is shown in Rendered mode, and again as raw source behind only the CSP and sandbox
    Then window.__pwned in the app is never set, the app URL never changes,
    And the canary host receives no request, and clicking the form button or javascript: link does nothing

  @search @api
  Scenario: Search finds HTML text but not markup
    When I search for a word that appears only inside an HTML note's body text
    Then the HTML note is listed, and searching for a tag name such as "blockquote" finds nothing in it

  @encrypted
  Scenario: HTML notes in an encrypted vault stay envelopes on disk
    Given the vault is encrypted
    When I save an edited HTML note
    Then the file on disk is an envelope (line 2 is "tnk: <n>") and no HTML appears in it

  @pending
  Scenario: Create a new HTML note from the sidebar
    # New-note creation is Markdown-only in this phase; HTML notes arrive by sync, import or the CLI.
