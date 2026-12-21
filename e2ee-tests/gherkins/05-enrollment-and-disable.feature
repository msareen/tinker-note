# Covers: lib/crypto/vaultLifecycle.ts (assessPreflight, gatherPreflight, runEncryptionEnrollment,
#   runDisableEncryption, abortDisableEncryption, MAX_PASSES = 3), lib/crypto/vaultConversion.ts,
#   lib/crypto/vaultConversionIO.ts, lib/crypto/exportZip.ts, lib/syncPause.ts, lib/vaultScan.ts,
#   server/api/vault/route.ts (PUT guard, DELETE), server/api/vault/scan/route.ts, server/api/recycle/route.ts,
#   server/api/media/route.ts (PUT), server/api/files/route.ts (rejectedVaultWrite),
#   lib/vaultWriteGuard.ts, lib/vaultStore.ts (tombstone, create flag), lib/vaultChange.ts,
#   components/settings/EncryptionSection.tsx, VaultSecurityModal.tsx, SettingsPaneContent.tsx
#
# SETUP RECIPE — "a separate-password test account" (no Google credentials needed):
#   1. Register + approve + sign in a password account (e2ee-tests/api-tests/session.ts, or /register
#      then set "approval": "approved" in ORGANIZER_DIR/.users.json).
#   2. While still signed in, delete ORGANIZER_DIR/<user dir>/.vault.json on disk.
#      DO NOT sign out afterwards: this account can no longer sign in by password.
#   3. Seed content now (plaintext is accepted while no vault exists): POST /api/files
#      {"path":"n01.md","content":"---\ntitle: n01\n---\nsecret-phrase-01"} etc.; recycle notes with
#      DELETE /api/files?path=…; upload an image with POST /api/media/upload (multipart field "file").
#   4. Reload "/editor" → heading "Create your vault" → Vault Password twice → submit →
#      heading "Save your recovery key" → tick the acknowledgement → Continue.
#   Result: GET /api/vault → 200, kekSource "separate-password", enrollment.state "running".
#   (A hand-deleted .vault.json leaves no tombstone; a vault removed by "Disable encryption" does — see
#   "Re-enabling after Disable".)
#   "fully-enrolled" additionally means the "Encrypt existing notes" run below has completed.
#
# Locating UI: Settings (gear) → "Vault" group → button "Vault Security" → modal heading "Vault Security".
# Wizard buttons are plain <button>s; match by visible text. Checkboxes are matched by label text.
# Do NOT: run against a live vault; sign out in a separate-password setup; edit .vault.json by hand
# except where a step says so.

Feature: Encrypt existing notes (enrollment) and Disable encryption (Phase 3.6)

  Background:
    Given a fresh vault dir
    And a separate-password test account, signed in

  # ======================= ENROLLMENT =======================

  @ui
  Rule: Encrypt existing notes

    Background:
      Given before vault creation the account had 10 plaintext notes "n01.md".."n10.md", each with frontmatter and a unique phrase "secret-phrase-NN"
      And 2 of 12 seeded notes were deleted into the recycle bin
      And 1 plaintext image "pic.png" was uploaded
      And the vault was then created, so enrollment.state is "running"
      And the vault is unlocked

    @smoke
    Scenario: Settings flags unfinished enrollment
      When I open Settings
      Then the "Vault Security" button shows "Action needed →"

    Scenario: The wizard describes the work
      When I open "Vault Security"
      Then I see the warning "Your existing notes aren't encrypted yet."
      When I click "Encrypt existing notes…"
      Then I see "This will encrypt 10 notes, 2 deleted notes and 1 attachment. Names and modified times are kept."
      And I see the "What this can't do." warning
      And the start button reads "Encrypt 12 notes"

    @smoke
    Scenario: Encrypt everything
      Given I record the on-disk mtime (seconds) of every note and recycled note
      When I open "Vault Security" and click "Encrypt existing notes…"
      And I tick "I have a backup of my notes."
      And I click "Encrypt 12 notes"
      Then the progress line passes "Notes… ", "Deleted notes… " and "Attachments… "
      And the "Encrypt existing notes" section disappears and the "Disable encryption…" button appears
      And every ".md" under the user dir and its ".recycle/" is an envelope on disk
      And ".media.json" has an "encryption" object on the "pic.png" entry
      And GET /api/vault returns enrollment.state "done" with no "direction" field
      And GET /api/vault/scan returns plaintextNotes 0, plaintextRecycle 0, plaintextMedia 0
      And grepping the user dir for "secret-phrase-" outside ".published/" and ".shared/" finds nothing
      And every recorded mtime is unchanged
      And Settings no longer shows "Action needed →"

    Scenario: Notes still open and read correctly after enrollment
      Given enrollment has completed
      When I open "n03.md"
      Then the editor shows "secret-phrase-03"
      And the image in a note referencing "pic.png" renders (its src is a "blob:" URL; data-media-src keeps "/api/media?path=…")

    Scenario: Start requires a backup acknowledgement
      When I open the wizard
      Then the "Encrypt 12 notes" button is disabled
      When I tick "I have a backup of my notes."
      Then the "Encrypt 12 notes" button is enabled

    Scenario: An empty vault needs no backup
      Given the account had no notes, recycled notes or attachments before vault creation
      When I open the wizard
      Then there is no "Download notes backup (.zip)" button
      And the start button reads "Encrypt now" and is enabled
      When I click it
      Then enrollment.state becomes "done"

    Scenario: The backup zip is decrypted, uncompressed and excludes attachments
      Given enrollment has completed
      And I open the Disable wizard (the same BackupBlock is used there)
      When I click "Download notes backup (.zip)"
      Then a file "tinker-note-backup-<YYYY-MM-DD>.zip" is downloaded
      And I see "Saved 12 notes."
      And the zip lists "n01.md".."n10.md" minus the 2 deleted ones, plus 2 entries under "_recycle-bin/"
      And every entry is plaintext containing its "secret-phrase-NN", stored with compression method 0
      And the zip contains no image

    Scenario: A leading BOM survives encryption
      Given before vault creation a note "bom.md" was written on disk whose bytes start with EF BB BF
      And enrollment has completed
      When I download the notes backup
      Then the zip entry "bom.md" starts with bytes EF BB BF

    @manual
    Scenario: The backup refuses archives the format cannot hold
      # Covered by lib/crypto/exportZip.test.ts; impractical to drive through the UI.
      Given more than 65,535 notes, or more than 4 GiB of note text
      Then the backup shows the error "too many files for a zip backup" or "backup too large for a zip"

    Scenario Outline: Each preflight blocker disables Start and is listed
      Given <condition>
      When I open the wizard
      Then the red blocker list contains "<message>"
      And the start button is disabled even with the backup box ticked
      When I clear the condition and click "Check again"
      Then the blocker disappears

      Examples:
        | condition                                                                                   | message                                                                                   |
        | "n01.md" is open and edited without saving (open Settings within 30 s, before autosave)     | 1 open note has unsaved changes — save (Ctrl+S) or close it first.                         |
        | the browser context is offline (playwright setOffline true)                                 | You're offline. Connect to your server and try again.                                     |
        | a note was created while POST /api/files was route-aborted, so 1 mutation is queued         | 1 change is still waiting to sync to the server. Wait for sync to finish.                 |

    # The "Unlock your vault first." blocker exists in assessPreflight but is unreachable in the UI:
    # a locked vault replaces the whole app with the unlock gate. It is covered by vaultLifecycle.test.ts.

    Scenario: Purge the recycle bin instead of encrypting it
      When I open the wizard
      And I tick "Permanently delete the 2 notes in the recycle bin instead of encrypting them."
      Then the start button reads "Encrypt 10 notes"
      And the intro no longer mentions "deleted note"
      When I tick the backup box and click "Encrypt 10 notes"
      Then DELETE /api/recycle?all=1 was sent before any PUT /api/files
      And GET /api/recycle returns "entries": []
      And ".recycle/" holds no ".md" files on disk

    Scenario: Existing API keys are listed as losing access
      Given an unrevoked API key labelled "old-cli" exists
      When I open the wizard
      Then I see "1 API key will stop being able to read your notes: old-cli. Create new keys afterwards (Settings → Manage API Keys) and update the CLI."

    Scenario: Stop, then resume where it left off
      Given the account had 300 plaintext notes before vault creation
      When I start enrollment and click "Stop" as soon as the progress shows "Notes… 1/300" or more
      Then the button reads "Stopping after the current item…"
      And I see "Stopped before finishing. Nothing is lost — your vault works normally, and running this again continues where it left off."
      And enrollment.state is still "running"
      Given I record the on-disk bytes of every note that is already an envelope
      When I click "Run again", tick the backup box and start
      Then the intro count is lower than 300
      And the run completes with enrollment.state "done"
      And every recorded envelope is byte-identical (already-encrypted notes are skipped, not re-encrypted)

    Scenario: Closing the tab mid-run is recoverable
      Given the account had 300 plaintext notes before vault creation
      When I start enrollment and close the tab at about 50%
      And I reopen "/editor", unlock, and open "Vault Security"
      Then I see "Encrypt existing notes…" again and Settings shows "Action needed →"
      And GET /api/vault/scan shows 0 < plaintextNotes < 300
      When I run the wizard again
      Then enrollment.state becomes "done"

    Scenario: A half-converted vault is usable
      Given enrollment was stopped part-way
      When I open one note that is an envelope on disk and one that is still plaintext
      Then both show their "secret-phrase-NN" text

    Scenario: One note that cannot be written blocks finalization
      Given "n05.md" on disk is read-only (chmod 444; the server must not run as root)
      When I run enrollment
      Then I see "Some notes could not be encrypted, so your vault is not marked fully encrypted yet. Everything still works; fix the problem below and run it again."
      And I see "1 item could not be converted and was left exactly as it was:" followed by "n05.md — Writing n05.md failed (500…"
      And "n05.md" on disk is unchanged plaintext
      And enrollment.state is still "running"
      When I make "n05.md" writable and click "Run again", then start
      Then enrollment.state becomes "done"

    Scenario: An attachment failure does not block finalization
      Given ".media/<pic id>.png" on disk is read-only
      When I run enrollment
      Then enrollment.state is "done" and GET /api/vault/scan reports plaintextMedia 1
      And "pic.png" on disk is unchanged

    @pending
    Scenario: The completion summary and attachment failures are shown after enrollment
      # Not reachable: EnrollmentSection returns null as soon as the store's vault is "done", unmounting
      # the wizard before its "Done — …" message and FailureList render (EncryptionSection.tsx:198, 246).
      When enrollment completes with one attachment failure
      Then I see "Done — 10 notes, 2 deleted notes encrypted. Your vault is now fully encrypted, and the server will refuse unencrypted notes."
      And the failure list names "pic.png"

    @manual
    Scenario: Verify-before-overwrite protects a note from a crypto bug
      # Needs fault injection into keyring.decryptNote; covered by lib/crypto/vaultConversion.test.ts.
      Given the in-memory verification round-trip is forced to differ for "n02.md"
      When I run enrollment
      Then the failure list shows "n02.md — verification failed: decrypted result differs from the original"
      And "n02.md" on disk is byte-identical to before

    @two-clients
    Scenario: A note written in the old form mid-run is caught by another pass
      Given the account had 300 plaintext notes before vault creation
      When client A starts enrollment
      And while it runs, client B (or a curl with B's session) POSTs plaintext "late.md"
      Then A's progress text shows "(pass 2)" at some point
      And "late.md" ends as an envelope and enrollment.state is "done"
      # At most 3 passes run (MAX_PASSES); a writer that keeps adding plaintext leaves the vault "running".

    Scenario: The sync loop is paused during conversion
      Given the account had 300 plaintext notes before vault creation
      When I record network requests while enrollment runs
      Then no GET /api/manifest request is sent between the first and last conversion PUT

    Scenario: Local caches are cleared afterwards
      Given before vault creation I opened "n01.md".."n03.md" so IndexedDB "tinker-note-docs" holds them as plaintext in stores "notes" and "documents"
      When enrollment completes
      Then neither store contains any record whose content includes "secret-phrase-"
      # The next sync tick refills "notes" — with envelopes.

    Scenario: A recycled note encrypted by enrollment can be restored
      Given enrollment has completed
      When I restore a recycled note from the recycle bin UI
      Then it reappears in the tree and opens showing its original text

    @api
    Scenario: The server refuses "done" while plaintext notes remain
      When I PUT /api/vault with the current record, enrollment.state "done" and the current expectedRev
      Then the response is 409 with "error": "enrollment-incomplete"
      And the body has a "scan" object with plaintextNotes > 0
      And GET /api/vault still shows state "running"

    @api
    Scenario: A plaintext recycled note alone also blocks "done"
      Given every live note is an envelope but one recycled note is plaintext
      When I PUT /api/vault with enrollment.state "done"
      Then the response is 409 "enrollment-incomplete" with scan.plaintextRecycle 1

    @api
    Scenario: Plaintext attachments do not block "done"
      Given every note and recycled note is an envelope and one attachment has no "encryption"
      When I PUT /api/vault with enrollment.state "done"
      Then the response is 200 with "ok": true and a new "rev"

    @api
    Scenario: Plaintext note writes are accepted while "running" and refused after "done"
      When I POST /api/files {"path":"plain.md","content":"hi"} while state is "running"
      Then the response is 200 and "plain.md" on disk starts with "---\ndate: '"
      When enrollment completes and I POST /api/files {"path":"late.md","content":"nope"}
      Then the response is 409 with "error": "vault-encrypted" and a "message" mentioning GET /api/version "features"
      And PUT /api/files {"path":"n01.md","content":"plain overwrite"} is also 409 "vault-encrypted"
      And "late.md" does not exist on disk

    @api
    Scenario: Conversion endpoints preserve recycle metadata
      Given a recycled note with id <id>
      When I PUT /api/recycle {"id":"<id>","content":"replaced"}
      Then the response is 200 {"ok":true}
      And GET /api/recycle?id=<id> returns "content": "replaced" with the same "fileName"
      And the recycled file's on-disk mtime is unchanged and its ".recycle.json" "size" is 8
      And PUT /api/recycle {"id":"missing","content":"x"} returns 404
      And PUT /api/recycle {"content":"x"} returns 400 "id and content are required"
      And once enrollment is "done", PUT /api/recycle {"id":"<id>","content":"plain"} returns 409 "vault-encrypted"
      # Changed: the recycle PUT now goes through lib/vaultWriteGuard.ts. While "running" it still accepts plaintext (Disable relies on it).

    @api
    Scenario: Media replace in place
      Given an attachment entry with id <mid>
      When I PUT /api/media (multipart: id=<mid>, file=<bytes>, encWrappedKey, encNoncePrefix, encChunkSize, encPlaintextSize, encGen)
      Then the response is 200 and ".media.json" shows the new "encryption" for <mid>
      When I PUT /api/media with id and file only
      Then the entry has no "encryption" and the bytes on disk equal the uploaded file
      And PUT /api/media with "encWrappedKey" but no "encGen" returns 400 "Malformed encryption metadata"
      And once enrollment is "done", PUT /api/media with id and file only (plaintext) returns 409 "vault-encrypted" and the bytes on disk are unchanged
      # Changed: the replace route is guarded by checkMediaWrite; "running" (either direction) still accepts plaintext.
      And GET /api/media?path=<file> responds with "Cache-Control: private, no-cache" and an "ETag"

  # ======================= DISABLE =======================

  @ui
  Rule: Disable encryption

    Background:
      Given the Enrollment rule's seed data was encrypted, so the vault is fully-enrolled
      And the vault is unlocked

    @smoke
    Scenario: Decrypt everything and remove the vault
      Given I saved the plaintext of every note before enrollment
      When I open "Vault Security"
      Then I see the heading "Disable encryption" and the button "Disable encryption…"
      When I click "Disable encryption…"
      Then I see "10 notes, 2 deleted notes and 1 attachment will be decrypted."
      When I tick "I have a backup of my notes."
      And I type the Vault Password into "Confirm your Vault Password"
      And I click "Decrypt and disable"
      Then I see "Encryption is off."
      And every note on disk is plaintext and byte-identical to its pre-enrollment bytes
      And every recycled note on disk is plaintext
      And ".media.json" has no "encryption" on "pic.png" and its bytes equal the original upload
      And ".vault.json" no longer exists and GET /api/vault returns 404
      And every note's on-disk mtime equals its pre-disable mtime
      When I reload "/editor"
      Then no unlock gate is shown and the notes open as plaintext

    Scenario: A note without frontmatter gains the standard header on disable
      Given before enrollment "bare.md" was written on disk without frontmatter
      When I disable encryption
      Then "bare.md" on disk starts with "---\ndate: '" and "source: web", followed by its original text

    Scenario: Wrong password blocks the run
      When I open the Disable wizard, tick the backup box, type "wrong password" and click "Decrypt and disable"
      Then I see "Incorrect Vault Password"
      And GET /api/vault still shows state "done"
      And no PUT /api/files was sent

    Scenario: Start needs both a backup tick and a password
      When I open the Disable wizard
      Then "Decrypt and disable" is disabled
      When I type the Vault Password
      Then it is still disabled
      When I tick "I have a backup of my notes."
      Then it is enabled

    Scenario: "Keep encryption" in the intro changes nothing
      When I open the Disable wizard and click "Keep encryption"
      Then I see "Disable encryption…" again and GET /api/vault still shows state "done"

    Scenario Outline: Preflight blockers apply to Disable too
      Given <condition>
      When I open the Disable wizard
      Then the blocker list contains "<message>" and "Decrypt and disable" is disabled

      Examples:
        | condition                         | message                                                |
        | an open tab has unsaved changes   | 1 open note has unsaved changes — save (Ctrl+S) or close it first. |
        | the browser context is offline    | You're offline. Connect to your server and try again.  |

    Scenario: Interrupted disable offers to finish or go back
      Given the vault holds 300 encrypted notes
      When I start Disable and click "Stop" part-way
      Then GET /api/vault shows enrollment {"state":"running","direction":"decrypting"}
      And the modal now shows the heading "Disable encryption — unfinished"
      # DisableWizard unmounts once the store's vault leaves "done", so its own
      # "Stopped before finishing. …" text is never visible (see @pending below).
      And I see "Turning encryption off was interrupted. Your notes are a mix of encrypted and plain, and everything still works."
      And I see the buttons "Keep encryption" and "Finish disabling"
      And Settings shows "Action needed →"

    Scenario: A resumed session after reload also offers to finish
      Given a disable was interrupted (state "running", direction "decrypting")
      When I reload, unlock and open "Vault Security"
      Then I see "Disable encryption — unfinished", not "Encrypt existing notes…"

    Scenario: Finish an interrupted disable
      Given a disable was interrupted
      When I type the Vault Password and click "Finish disabling"
      Then ".vault.json" is gone and every note on disk is plaintext
      And I see "Encryption is off."

    Scenario: "Finish disabling" needs the password
      Given a disable was interrupted
      Then "Finish disabling" is disabled until the password field is non-empty
      When I type "wrong password" and click it
      Then I see "Incorrect Vault Password"

    Scenario: Go back to encrypted after an interrupted disable
      Given a disable was interrupted
      When I click "Keep encryption"
      Then GET /api/vault shows enrollment {"state":"running","direction":"encrypting"}
      And the section now shows "Encrypt existing notes…"
      When I run "Encrypt existing notes" to completion
      Then every note on disk is an envelope and enrollment.state is "done"

    Scenario: A corrupt envelope keeps the Vault Key
      Given I altered one base64 character in the body of "n04.md" on disk
      When I run Disable
      Then ".vault.json" still exists with state "running", direction "decrypting"
      And the modal shows "Disable encryption — unfinished"
      And every other note on disk is plaintext
      When I type the Vault Password and click "Finish disabling"
      Then I see "1 item could not be converted and was left exactly as it was:" and "n04.md"
      And ".vault.json" still exists

    @pending
    Scenario: The first Disable run shows its own outcome
      # Not reachable: DisableSection returns null once the vault is no longer "done", so
      # DisableFinished ("Encryption could not be fully disabled, so your Vault Key was kept and nothing
      # is lost. …" / "Stopped before finishing. …") and its FailureList never render.
      When a Disable run stops or fails
      Then I see its outcome message and failure list in the Disable section

    Scenario: Notes saved during an unfinished disable are stored as plaintext
      Given a disable was interrupted
      When I edit "n01.md" and press Ctrl+S
      Then PUT /api/files returns 200
      # The browser still encrypts (vault unlocked); the server accepts either form while "running".

    Scenario: The sync loop is paused during Disable
      When I record network requests while Disable runs on 300 notes
      Then no GET /api/manifest request is sent during the run

    Scenario: Local caches are cleared after Disable
      When Disable completes
      Then IndexedDB "tinker-note-docs" stores "notes" and "documents" hold no envelope records

    @two-clients
    Scenario: A stale second device cannot orphan an envelope afterwards
      Given client B is unlocked with "n01.md" open
      When client A completes Disable
      And B edits "n01.md" and presses Ctrl+S
      Then B's PUT /api/files returns 409 with "error": "no-vault"
      And "n01.md" on disk is still plaintext
      And B shows the warning toast "Encryption settings changed on another device. Unlock again to continue — unsynced edits are kept."
      And B re-checks the vault, finds none, and shows the editor without a gate (the skip flag was set by Disable)
      And B shows the info toast "1 unsynced note kept and will sync shortly."
      And after B's next sync "n01.md" on disk holds B's edit as plaintext
      # lib/vaultChange.ts: rescue with the old key, lock, checkVault(), write the rescued note back as plaintext.

    @two-clients
    Scenario: A stale second device notices Disable on its next sync
      Given client B is unlocked and idle
      When client A completes Disable and B's sync loop runs (force a sync)
      Then GET /api/manifest returned "vault": null to B
      And B shows the warning toast and the editor stays usable without an unlock gate

    @login-password
    Scenario: Disable is unavailable for an email/password account
      Given a freshly registered email/password account (its vault is "login-password", state "done")
      When I open "Vault Security"
      Then I see "Not available for email/password accounts: your password is also how you sign in, and signing in depends on the vault."
      And there is no "Disable encryption…" button

  # ======================= RE-ENABLING AFTER DISABLE =======================

  @ui
  Rule: Re-enabling after Disable (vault tombstone)

    Background:
      Given the vault was fully enrolled at gen 1, rev R, then Disable completed
      And ".vault-tombstone.json" in the user dir has lastGen 1, lastRev >= R and a deletedAt

    Scenario: A new vault continues above the old one
      When I reload "/editor"
      And I open Settings > "Vault" > "Enable encryption" (this clears the skip flag, so "Create your vault" shows)
      And I create the vault with the Vault Password
      Then GET /api/vault returns gen 2 and rev greater than the tombstone's lastRev
      And the recovery key screen appears as usual

    @two-clients
    Scenario: A stale tab cannot resurrect or write into the new vault
      Given client B was unlocked before the Disable and still holds the old key
      And client A has re-created the vault (gen 2) and encrypted its notes
      When B saves "n01.md"
      Then the PUT /api/files returns 409 "stale-vault" (B's envelope has gen 1 < vault.gen 2)
      And B shows "Encryption settings changed on another device. Unlock again to continue — unsynced edits are kept."
      And the note on disk is unchanged

    @api
    Scenario: A stale client cannot re-create a deleted vault
      Given the vault was deleted by Disable
      When I PUT /api/vault with a valid vault and expectedRev 0 but without "create"
      Then the response is 409 with error "no-vault"
      And GET /api/vault is still 404
      When I PUT it with "create": true and a vault whose gen is 1
      Then the response is 409 "gen-too-low" with "minGen" 2
      When I PUT it with "create": true and a vault whose gen is 2
      Then the response is 200 and the new rev is above the tombstone's lastRev

    @api
    Scenario: A stale client's expectedRev can never match the new vault
      Given the old vault ended at rev 9 and a new vault was created
      When I PUT /api/vault with expectedRev 1 (an old tab's value)
      Then the response is 409 "vault-conflict"

    @api
    Scenario: Editing a vault that no longer exists is refused, not recreated
      Given the account has no ".vault.json"
      When I PUT /api/vault with a valid vault and expectedRev 3 (an update, not a create)
      Then the response is 409 with error "no-vault" and a message ending "Reload."
      And ".vault.json" still does not exist

  # ======================= SERVER GUARDRAILS FOR DELETE =======================

  @api
  Rule: DELETE /api/vault only removes a vault that holds no ciphertext

    Scenario: Missing rev
      When I DELETE "/api/vault" with no query string
      Then the response is 400 "rev must be a non-negative integer"

    Scenario: No vault
      Given the account has no ".vault.json"
      When I DELETE "/api/vault?rev=1"
      Then the response is 404 "No vault to delete"

    Scenario: Stale rev
      Given the vault is at rev 3
      When I DELETE "/api/vault?rev=2"
      Then the response is 409 "vault-conflict" with a "current" record whose rev is 3

    Scenario: Refused on a vault that is not disabling
      Given a fully-enrolled vault at rev <rev>
      When I DELETE "/api/vault?rev=<rev>"
      Then the response is 409 "not-disabling"

    Scenario: Refused while ciphertext remains
      Given state "running" with direction "decrypting" and one envelope note left
      When I DELETE "/api/vault?rev=<rev>"
      Then the response is 409 "vault-not-empty" with scan.envelopeNotes 1
      And ".vault.json" still exists

    Scenario: An encrypted attachment alone also blocks DELETE
      Given state "running", direction "decrypting", no envelope notes, one attachment with "encryption"
      When I DELETE "/api/vault?rev=<rev>"
      Then the response is 409 "vault-not-empty" with scan.encryptedMedia 1

    @login-password
    Scenario: Refused for a login-password vault
      Given an email/password account's vault at rev <rev>
      When I DELETE "/api/vault?rev=<rev>"
      Then the response is 400 and the error mentions "email/password account"

    Scenario: Succeeds once clean
      Given state "running", direction "decrypting", and GET /api/vault/scan reports 0 envelopeNotes, envelopeRecycle and encryptedMedia
      When I DELETE "/api/vault?rev=<rev>"
      Then the response is 200 {"ok":true} and GET /api/vault is 404
