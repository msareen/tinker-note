Feature: Encrypt existing notes and Disable encryption (Phase 3.6)

  # ================= ENROLLMENT =================

  Background:
    Given a fresh vault dir

  @ui
  Rule: Encrypt existing notes

    Background:
      Given a separate-password vault with enrollment.state "running"
      And 10 plaintext notes, 2 recycled notes and 1 plaintext image

    @smoke
    Scenario: Settings flags unfinished enrollment
      When I open Settings
      Then I see "Action needed →" next to Vault

    @smoke
    Scenario: Encrypt everything
      When I open Vault Security > "Encrypt existing notes…"
      And I download the backup zip and click Start
      Then progress reaches 100%
      And every note and recycled note on disk is an envelope
      And enrollment.state is "done"
      And grepping the vault dir for a known plaintext phrase finds nothing
      And note mtimes are unchanged

    Scenario: Start requires a backup
      Then Start is disabled
      When I tick "I have a backup of my notes."
      Then Start is enabled

    Scenario: Empty vault skips the backup requirement
      Given the account has no notes
      Then Start is enabled immediately

    Scenario: Backup zip is valid and decrypted
      When I download the backup
      Then it is a valid zip with plaintext notes, deleted notes under "_recycle-bin/", and no attachments

    Scenario Outline: Blockers prevent starting
      Given <condition>
      Then the wizard lists a blocker and Start is disabled

      Examples:
        | condition                          |
        | a tab has unsaved changes          |
        | there are queued offline mutations |
        | the vault is locked                |
        | the browser is offline             |

    Scenario: Purge the recycle bin instead of encrypting it
      When I choose to delete the recycle bin and run enrollment
      Then no recycled files remain

    Scenario: API keys warning
      Given API keys exist
      Then the wizard lists them as losing access

    Scenario: Interrupted enrollment resumes
      Given I close the tab at about 50%
      When I reopen, unlock and resume
      Then remaining notes convert and state becomes "done"
      And already-encrypted notes are not re-encrypted

    Scenario: A half-converted vault is usable
      Given enrollment is interrupted
      Then plaintext and encrypted notes both open

    Scenario: One failing note blocks finalization
      Given one note cannot be converted
      Then state stays "running" and the failure is listed with a retry

    Scenario: Verify-before-overwrite
      Given the verify step is forced to mismatch for one note
      Then that note on disk is unchanged and appears in the failure list

    Scenario: The sync loop is paused during conversion
      Then no sync pulls or pushes occur between start and finish

    Scenario: Local caches are cleared afterwards
      Then IndexedDB "notes" and "docs" hold no plaintext

    @api
    Scenario: Server refuses "done" while plaintext remains
      When I PUT "/api/vault" with enrollment.state "done"
      Then the response is 409 "enrollment-incomplete" with counts

    @api
    Scenario: Plaintext accepted while "running", refused after "done"
      When I POST plaintext to "/api/files" while running
      Then the response is 200
      When enrollment is completed and I POST plaintext again
      Then the response is 409 "vault-encrypted"

  # ================= DISABLE =================

  @ui
  Rule: Disable encryption

    Background:
      Given a separate-password vault with enrollment.state "done"
      And 10 encrypted notes, 2 encrypted recycled notes and 1 encrypted image

    @smoke
    Scenario: Decrypt everything and remove the vault
      When I open Vault Security > "Disable encryption…"
      And I enter the Vault Password, tick the backup box and click Start
      Then every note on disk is plaintext and byte-identical to the originals
      And the image is plaintext again
      And ".vault.json" no longer exists
      And I see "Encryption is off"
      And reloading shows no unlock gate

    Scenario: Wrong password blocks Start
      When I enter a wrong Vault Password
      Then nothing changes

    Scenario: Backup acknowledgement is required
      Then Start is disabled until the box is ticked

    Scenario: Interrupted disable offers to finish or go back
      Given I close the tab at about 50%
      When I reopen and unlock
      Then I see "Disable encryption — unfinished" with Finish and Go back options

    Scenario: Finish an interrupted disable
      When I choose Finish
      Then the vault is removed and all notes are plaintext

    Scenario: Abort an interrupted disable
      When I choose to go back to encrypted
      Then the decrypted notes are re-encrypted and state becomes "done"

    Scenario: Notes saved during disable stay readable
      Given disable is in progress
      When a note is saved
      Then the server accepts it as plaintext

    @two-clients
    Scenario: A stale second device cannot write envelopes afterward
      Given device B still holds the key in memory
      When disable completes and B saves a note
      Then the server responds 409 "no-vault"

    @api
    Scenario: DELETE is refused on a normal vault
      When I DELETE "/api/vault?rev=<rev>"
      Then the response is 409 "not-disabling"

    @api
    Scenario: DELETE is refused while ciphertext remains
      Given state "running" with direction "decrypting" and one envelope left
      When I DELETE the vault
      Then the response is 409 "vault-not-empty"

    @api
    Scenario: DELETE with a stale rev
      Then the response is 409 "vault-conflict"

    @api
    Scenario: DELETE with no vault
      Then the response is 404
