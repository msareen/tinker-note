# Covers: lib/crypto/envelope.ts, lib/crypto/records.ts, lib/crypto/recordIds.ts,
#   lib/crypto/keyring.ts (encryptNote/decryptNote, encrypt/decryptAttachment*),
#   lib/crypto/attachments.ts, lib/crypto/mediaBlobCache.ts, lib/docCache.ts,
#   lib/noteCache.ts, hooks/useOpenFile.ts, hooks/useEditor.ts,
#   lib/offlineMutations.ts, hooks/useMediaUpload.ts, lib/photoNote.ts,
#   server/api/files/route.ts, server/api/files/copy, server/api/search,
#   server/api/media/route.ts, server/api/media/upload/route.ts, server/api/recycle/route.ts,
#   lib/vaultWriteGuard.ts (checkNoteWrite/checkMediaWrite), lib/vaultChange.ts,
#   server/api/ai/transcribe-image/route.ts, components/Editor/{ResizableImage,AudioBlock}.
#
# Disk layout (relative to the user dir): notes at "<path>.md"; attachments at
# ".media/<mediaId><ext>"; attachment registry ".media.json" = { version: 1, entries: [...] }.
# Envelope header fields, in order: tnk, id, alg (A256GCM), gen, rk, iv, plen.
# IndexedDB: database "tinker-note-docs", stores "documents" (docCache) and
# "notes" (noteCache), both keyed by path, content in field "content".
@ui
Feature: Notes and attachments are encrypted at every boundary

  # "I create note "<p>" with body "<t>"": create a note in the app (sidebar
  # new-note, or "New note here" on a folder), type <t>, press Ctrl+S, then
  # rename it to <p> via sidebar context menu "Rename" (native prompt
  # "New name:", answer without ".md"). Never create it on disk or by raw API —
  # the browser must do the encrypting. The sidebar hides ".md".
  Background:
    Given an unlocked, fully-enrolled vault

  # ---------- notes ----------

  @smoke
  Scenario: Create a note and verify ciphertext on disk
    When I create note "a.md" with body "needle-AAA"
    Then "a.md" on disk is an envelope and does not contain "needle-AAA"
    And its header has alg "A256GCM", gen 1 and plen equal to the UTF-8 byte length of the saved plaintext
    And reopening "a.md" shows "needle-AAA"

  Scenario: Each save uses a fresh Record Key but keeps the record id
    Given "a.md" saved twice with identical content
    Then the two on-disk versions differ byte-for-byte (rk, iv and body all differ)
    And both have the same "id:" header value
    And both decrypt to the same plaintext

  Scenario: Rename keeps the note readable and its record id
    Given "a.md" exists and I note its on-disk "id:" value
    When I rename "a.md" to "b.md" via context menu "Rename"
    Then "b.md" opens with the original text and "a.md" is gone on disk
    And the "id:" header of "b.md" on disk equals the noted value
    When I edit "b.md" and press Ctrl+S
    Then the "id:" header of "b.md" on disk still equals the noted value

  Scenario: A new note gets its own record id
    Given "a.md" exists
    When I create note "c.md" with body "other"
    Then the "id:" header of "c.md" differs from that of "a.md"

  Scenario: Move into a folder keeps the note readable
    # Runner note: dnd-kit needs REAL pointer movement. The synthetic drag of
    # playwright-cli can show a move in the sidebar that the server never got.
    Given a folder "work" exists
    When I drag "b.md" into folder "work" using real mouse steps
    Then "work/b.md" exists on disk, is byte-identical to the old "b.md", and opens with the original text
    And after a reload and unlock the sidebar and the server agree

  Scenario: Move with Cut and Paste
    # Cut/Paste live in the SIDEBAR context menu (right-click), not the note's ⋯ menu.
    When I right-click "b" in the sidebar and choose "Cut"
    And I right-click folder "work" and choose "Paste"
    Then "work/b.md" opens with the original text

  Scenario: Copy and Paste duplicates the envelope verbatim
    When I right-click "a" and choose "Copy", then right-click folder "work" and choose "Paste"
    Then "work/a.md" on disk is byte-identical to "a.md" (same "id:" header)
    And "work/a.md" opens with the same text as "a.md"

  Scenario: An envelope copied to another path on disk still decrypts
    # The AAD is the canonical header only; the PATH is not bound in. A server
    # can therefore move/swap whole envelopes between paths undetectably.
    When I copy "a.md" to "c.md" directly on disk
    And I click the sidebar ↻ refresh button (the server tree cache ignores disk edits) and open "c"
    Then "c.md" shows the text of "a.md"

  Scenario Outline: Tampered envelopes never render plaintext or garbage
    # Use a NEW browser context (empty IndexedDB) — otherwise the cached
    # plaintext copy is shown and the failed revalidation is only logged.
    Given "a.md" contains "needle-AAA"
    When I <tamper> in "a.md" on disk
    And I open "/editor" in a new browser context, unlock and click "a" in the sidebar
    Then no editor tab with "needle-AAA" or "tnk:" appears
    # Current behaviour: the failure is swallowed silently (useOpenFile's catch)
    # — no toast, no console error, the click just does nothing.

    Examples:
      | tamper                                                     |
      | change one base64url character in the body                 |
      | change the "id:" header value                              |
      | change "plen:" by 1                                        |
      | add a header line "extra: 1" before the closing "---"      |
      | delete the last body line                                  |

  Scenario: Search runs client-side
    # Plain text matches filenames only; a leading ":" switches to content search.
    When I press Ctrl+P and type ":needle-AAA"
    Then "a.md" is in the results with the matching line
    And "GET /api/search?q=needle-AAA" returns 409 with error "vault-encrypted"

  Scenario: Autosave encrypts
    When I type in "a.md" and wait 35 seconds without pressing Ctrl+S
    Then the on-disk file changed and is still an envelope

  Scenario: Empty note round-trips
    When I create note "empty.md" with no body
    Then "empty.md" on disk is an envelope with "plen: 0"
    And it reopens empty

  Scenario: Unicode survives
    When I save a note containing "naïve 🙂 漢字 ①"
    Then after reload and unlock the content is identical

  # Leading-BOM preservation (bytesToUtf8 ignoreBOM) is not reachable from the
  # editor or drag-drop import (File.text() strips the BOM); it belongs to the
  # enrollment/disable round trip in feature 05.

  Scenario: Large note
    When I save a 2 MB note
    Then it round-trips identically and its plen equals its UTF-8 byte length

  # ---------- local caches (IndexedDB) ----------

  Scenario: IndexedDB caches hold only envelopes
    Given I opened and edited "a.md" (body "needle-AAA")
    When I read IndexedDB "tinker-note-docs" stores "documents" and "notes" for key "a.md" via page.evaluate
    Then each record's "content" is an envelope and does not contain "needle-AAA"

  Scenario: Cached notes open offline as plaintext, never double-wrapped
    Given "a.md" was opened once while online
    When I set the browser context offline and reopen "a"
    Then the editor shows "needle-AAA"
    And the editor text does not contain "tnk:"

  # ---------- API guards on /api/files ----------

  @api
  Scenario: Plaintext write refused once enrolled
    When I POST "/api/files" with { path: "p.md", content: "plain" }
    Then the response is 409 with error "vault-encrypted"
    And "p.md" does not exist on disk
    When I PUT "/api/files" with { path: "a.md", content: "plain" }
    Then the response is 409 with error "vault-encrypted" and "a.md" on disk is unchanged

  @api
  Scenario: Empty plaintext body is refused too
    When I POST "/api/files" with { path: "e.md" } and no content
    Then the response is 409 with error "vault-encrypted"

  @api
  Scenario: Server does not rewrite envelopes
    When I POST a valid envelope to "/api/files" as "env.md"
    Then the response content equals what I sent
    And the file on disk is byte-identical to what I sent (no "date:"/"source:" frontmatter added)

  @api
  Scenario: Envelope refused when the account has no vault
    Given the account's ".vault.json" has been deleted on disk
    When I PUT "/api/files" with an envelope for "a.md"
    Then the response is 409 with error "no-vault"
    And the message contains "Reload to continue"

  # ---------- attachments ----------

  # Upload: paste into the editor, or setInputFiles on the editor's hidden
  # <input type="file" accept="image/*,audio/*,video/*,.heic,.heif">.
  @smoke
  Scenario: Image is stored encrypted and displays
    When I upload a 100 KB PNG into "img.md"
    Then ".media/<uuid>.png" on disk does not start with the PNG magic bytes 89 50 4E 47
    And its size is plaintextSize + 16 × ceil(plaintextSize / 65536)
    And its ".media.json" entry has type "image/png" and encryption { wrappedKey, noncePrefix, chunkSize: 65536, plaintextSize: 102400, gen: 1 }
    And the rendered <img> has naturalWidth > 0
    And the markdown (Code mode) contains "media://<uuid>.png"

  Scenario: Rendered media uses a blob URL but keeps the canonical URL
    Given an encrypted image is shown in the editor
    Then the <img> "src" starts with "blob:"
    And its "data-media-src" attribute is "/api/media?path=<uuid>.png"
    And Code mode still shows "media://<uuid>.png", never "blob:"

  Scenario: Image resize persists
    When I drag the image's bottom-right resize handle to 300px and save
    Then the markdown contains "|w:300"
    And the image still renders from a "blob:" src

  Scenario: Audio plays and seeks from a decrypted blob
    # Encrypted media is fetched whole and decrypted into a blob: URL, so the
    # browser seeks inside the blob — no HTTP Range requests are made.
    Given an uploaded 3 MB MP3 in a note
    Then the <audio> "src" starts with "blob:"
    When the player seeks to 50%
    Then playback continues (currentTime advances)

  # The WYSIWYG editor has no video node (only ResizableImage and AudioBlock),
  # and nothing resolves an encrypted <video> src to a blob URL.
  @pending
  Scenario: Video plays
    Given an uploaded MP4 in a note
    Then the video reaches readyState >= 3

  Scenario: Truncated ciphertext is detected
    When I truncate the encrypted media file on disk by 64 KiB and reload
    Then the image fails to load (naturalWidth 0) and no "blob:" src is set

  Scenario: Deleting an attachment removes the file
    When I delete the attachment in the media manager and accept the confirm "Delete "<name>"? This cannot be undone."
    Then ".media/<uuid>.png" no longer exists on disk
    And ".media.json" has no entry with that id

  Scenario: HEIC is stored untranscoded when encrypted
    # Server transcoding is skipped for ciphertext; the client does NOT convert
    # HEIC before encrypting either, so the image cannot render in Chrome.
    When I upload "photo.heic"
    Then the stored file is ".media/<uuid>.heic" and its entry type is "image/heic"

  @pending
  Scenario: HEIC is converted to JPEG client-side before encryption
    # Not built: hooks/useMediaUpload.ts encrypts HEIC bytes as-is.
    When I upload "photo.heic"
    Then the stored entry is "image/jpeg" and the image renders

  @api
  Scenario: Range requests still work on ciphertext
    Given an encrypted attachment "<uuid>.mp3"
    When I GET "/api/media?path=<uuid>.mp3" with header "Range: bytes=0-99"
    Then the response is 206 with "Content-Range: bytes 0-99/<on-disk size>" and "Accept-Ranges: bytes"
    And the body equals the first 100 bytes of the file on disk
    When I GET it with "Range: bytes=999999999-"
    Then the response is 416

  @api
  Scenario: Media ETag caching
    When I GET "/api/media?path=<file>"
    Then the response has "Cache-Control: private, no-cache" and a weak ETag 'W/"<size>-<mtimeMs>"'
    When I GET it again with that ETag in If-None-Match
    Then the response is 304

  @api
  Scenario: Upload with malformed encryption metadata
    When I POST multipart "/api/media/upload" with a file and encWrappedKey but mediaId "not-a-uuid"
    Then the response is 400 with error "Malformed encryption metadata"

  @api
  Scenario: Encrypted upload uses the client's mediaId
    When I POST multipart "/api/media/upload" with an encrypted file, mediaId "<uuid>" and all enc* fields
    Then the response entry.id is "<uuid>" and entry.filename is "<uuid>.<ext>"

  # Guard added with lib/vaultWriteGuard.ts#checkMediaWrite (upload, PUT and PATCH /api/media).
  @api
  Scenario: Plaintext media upload refused once enrolled
    When I POST multipart "/api/media/upload" with a plain PNG and no enc* fields
    Then the response is 409 with error "vault-encrypted"
    And no new file appears under ".media/" and ".media.json" is unchanged

  @api
  Scenario: Encrypted media upload refused when the account has no vault
    Given the account's ".vault.json" has been deleted on disk
    When I POST multipart "/api/media/upload" with an encrypted file, a fresh mediaId and all enc* fields
    Then the response is 409 with error "no-vault"
    And no new file appears under ".media/"

  @api
  Scenario: Encrypted media encrypted under a replaced key is refused
    Given the vault is at gen 2
    When I POST multipart "/api/media/upload" with all enc* fields and encGen 1
    Then the response is 409 with error "stale-vault" and "vaultGen" 2
    When I repeat it with encGen 2
    Then the response is 200

  @api
  Scenario: Replacing or re-keying an attachment obeys the same guard
    Given an encrypted attachment "<uuid>"
    When I PUT "/api/media" (multipart: id, file, no enc* fields) to store it as plaintext
    Then the response is 409 with error "vault-encrypted" and the file on disk is unchanged
    When I PATCH "/api/media" with JSON { id: "<uuid>", encryption: {…, gen: <below the vault's gen>} }
    Then the response is 409 with error "stale-vault"
    When I PATCH it with JSON { id: "<uuid>", newName: "x" } only
    Then the response is 200 (a rename carries no encryption metadata and is not guarded)

  # saveMediaFile does not check for an existing id: the bytes are overwritten
  # and a duplicate .media.json entry is appended.
  @api @pending
  Scenario: Re-using an existing mediaId is refused
    Given an encrypted attachment with id "<uuid>"
    When I POST another encrypted upload with mediaId "<uuid>"
    Then the response is 409 and the original file is unchanged

  @api
  Scenario: AI transcription refuses encrypted attachments
    # Only a zero-knowledge vault: the server can't open the bytes. (A server-managed vault is decrypted in memory — feature 07.)
    When I POST "/api/ai/transcribe-image" with { filename: "<uuid>.png" } for an encrypted image
    Then the response is 501 with error "Transcription is not available for end-to-end encrypted attachments"

  # ---------- vault-change guards on notes ----------

  @api
  Scenario: An envelope encrypted under a replaced key is refused
    Given the vault is at gen 2 (one rotation done)
    When I POST "/api/files" with an envelope whose header has "gen: 1" as "old.md"
    Then the response is 409 with error "stale-vault", "vaultGen" 2 and a message containing "Reload and unlock again"
    And "old.md" does not exist on disk
    When I PUT "/api/files" with the same envelope for existing "a.md"
    Then the response is 409 "stale-vault" and "a.md" on disk is unchanged

  @api
  Scenario: An envelope one generation ahead is accepted (rotation in progress)
    Given the vault is at gen 1 and a rotation has started
    When I PUT "/api/files" with an envelope whose header has "gen: 2" for "a.md"
    Then the response is 200

  @api
  Scenario: An envelope whose header cannot be parsed is left to the client
    # envelopeGen() returns null, so the guard lets it through; the client reports the decrypt failure.
    When I POST "/api/files" with content "---\ntnk: 1\n---\nnot-a-real-envelope" as "junk.md"
    Then the response is 200 and "junk.md" on disk is byte-identical to what was sent

  @api
  Scenario: Recycle-bin content is guarded like a note
    Given "a.md" was deleted so it sits in the recycle bin with id "<rid>"
    When I PUT "/api/recycle" with { id: "<rid>", content: "plain" }
    Then the response is 409 with error "vault-encrypted"
    When I PUT "/api/recycle" with { id: "<rid>", content: <an envelope with gen below the vault's> }
    Then the response is 409 with error "stale-vault"
    When I PUT "/api/recycle" with { id: "does-not-exist", content: <a current envelope> }
    Then the response is 404

  @two-clients
  Scenario: A note saved after the vault changed elsewhere is not lost
    # lib/vaultChange.ts: the save is refused (stale-vault / no-vault), the tab keeps its text,
    # rescues unsynced notes under the old key, locks, re-checks, and re-encrypts them under the new key.
    Given browser A and browser B are both unlocked and B rotates the Vault Key (feature 04)
    When in browser A I type "typed-after-rotation" into "a.md" and press Ctrl+S
    Then the save does not report success and the editor still shows "typed-after-rotation"
    And browser A shows the unlock gate (or unlocks itself if the device is trusted)
    When browser A unlocks
    Then "a.md" opens with "typed-after-rotation" and after the next sync its on-disk envelope has the new gen

  @ui
  Scenario: Attachment display on a phone viewport
    Given the viewport is 375x667 and an encrypted image is in "img.md"
    Then the <img> has a "blob:" src, naturalWidth > 0, and its width does not exceed the editor column
    And the page has no horizontal scrollbar
