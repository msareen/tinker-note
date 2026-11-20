@ui
Feature: Notes and attachments are encrypted at every boundary

  Background:
    Given an unlocked, fully-enrolled vault

  # ---------- notes ----------

  @smoke
  Scenario: Create a note and verify ciphertext on disk
    When I create "a.md" with body "needle-AAA" and press Ctrl+S
    Then "a.md" on disk is an envelope and does not contain "needle-AAA"
    And reopening "a.md" shows "needle-AAA"

  Scenario: Each save uses a fresh Record Key
    Given "a.md" saved twice with identical content
    Then the two on-disk versions differ byte-for-byte
    And both decrypt to the same plaintext

  Scenario: Rename keeps the note readable
    When I rename "a.md" to "b.md"
    Then "b.md" opens with the original text and "a.md" is gone

  Scenario: Move into a folder keeps the note readable
    # Runner note: dnd-kit needs REAL pointer movement. The synthetic drag of
    # playwright-cli can show a move in the sidebar that the server never got.
    When I drag "b.md" into folder "work" using real mouse steps
    Then "work/b.md" exists on disk and opens with the original text
    And after a reload the sidebar and the server agree

  Scenario: Move with Cut and Paste
    When I choose "Cut" in the note's menu and "Paste" on folder "work"
    Then "work/b.md" opens with the original text

  Scenario: Copying an envelope to another path fails to decrypt
    When I copy "a.md" to "c.md" directly on disk
    Then opening "c.md" shows an error, never the plaintext
    # the path is bound into the AAD

  Scenario: Tampered ciphertext is rejected
    When I flip one byte in the body of "a.md" on disk and reload
    Then opening "a.md" shows an error, not garbled text

  Scenario: Search runs client-side
    # Plain text matches filenames only; the ":" prefix searches note content.
    When I press Ctrl+P and type ":needle-AAA"
    Then "a.md" is in the results with the matching line
    And "GET /api/search" returns 409 "vault-encrypted"

  Scenario: Autosave encrypts
    When I type in "a.md" and wait 35 seconds
    Then the on-disk file changed and is still an envelope

  Scenario: Empty note round-trips
    When I save "empty.md" with no body
    Then it reopens empty

  Scenario: Unicode and BOM survive
    When I save a note starting with a BOM and containing emoji and CJK
    Then after reload the content is identical

  Scenario: Large note
    When I save a 2 MB note
    Then it round-trips identically

  @api
  Scenario: Plaintext write refused once enrolled
    When I POST "/api/files" with path "p.md" and plain content
    Then the response is 409 "vault-encrypted"

  @api
  Scenario: Server does not rewrite envelopes
    When I POST an envelope to "/api/files"
    Then the file on disk is byte-identical to what I sent

  # ---------- attachments ----------

  @smoke
  Scenario: Image is stored encrypted and displays
    When I paste a 100 KB PNG into "img.md"
    Then the media file on disk does not start with the PNG magic bytes
    And the image renders (naturalWidth > 0)
    And the markdown stays "media://<uuid>.png"

  Scenario: Image resize persists
    When I drag the resize handle to 300px and save
    Then the markdown contains "|w:300"

  Scenario: Audio supports seeking via Range
    Given an uploaded 3 MB MP3
    When the player seeks to 50%
    Then playback continues

  Scenario: Video plays
    Given an uploaded MP4
    Then the video reaches readyState >= 3

  Scenario: Truncated ciphertext is detected
    When I truncate the encrypted media file on disk by 64 KiB
    Then the image fails to load

  @api
  Scenario: Media ETag caching
    When I GET "/api/media?path=<file>" with the previous ETag in If-None-Match
    Then the response is 304

  @api
  Scenario: AI transcription refuses encrypted attachments
    When I POST "/api/ai/transcribe-image" for an encrypted attachment
    Then the response is 501

  Scenario: Deleting an attachment removes the file
    When I delete the attachment
    Then it no longer exists on disk
