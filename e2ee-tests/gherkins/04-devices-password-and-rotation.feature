@ui
Feature: Devices, Vault Password change, recovery key, and key rotation

  Background:
    Given an unlocked, fully-enrolled separate-password vault with 5 notes

  # ---------- devices ----------

  # There is no "trust this device" button for the browser you are in. A new
  # browser shows a pairing code on its unlock gate; an already-unlocked device
  # adds it under Settings > Devices > Add device (asks for the Vault Password).
  @smoke @two-clients
  Scenario: Pairing a browser enables silent unlock
    Given browser B is signed in and shows the unlock gate with a pairing code
    When browser A opens Settings > Devices > Add device, pastes the code and enters the Vault Password
    And B clicks the check-again button
    Then B unlocks
    And after B reloads it unlocks without a prompt

  @two-clients
  Scenario: Removing the device restores prompting
    Given B is paired
    When A revokes it and confirms the dialog
    And B reloads
    Then B shows the unlock gate

  Scenario: Malformed pairing code
    When I paste "not-a-code" into the pairing field
    Then I see "Invalid pairing code" and the list still says "No trusted devices yet."

  Scenario: A pairing code carries no secret
    When I decode B's pairing code
    Then it yields a deviceId and a 32-byte public key only

  Scenario: Device private key is non-extractable
    When I call crypto.subtle.exportKey on the stored device key
    Then it throws

  @two-clients
  Scenario: Revoked device stops unlocking
    Given B is trusted
    When A removes B and B reloads
    Then B shows the unlock gate

  @two-clients @api
  Scenario: Concurrent device additions do not lose a wrap
    When A and B add devices at the same moment
    Then ".vault.json" contains both wraps

  # ---------- password & recovery key ----------

  @smoke
  Scenario: Change the Vault Password
    When I change the password to a new valid one
    Then I see "Password changed. No note was re-encrypted — this only rewrapped your Vault Key."
    And only ".vault.json" changed on disk (no note or attachment file)
    And after lock + unlock the new password works and the old one fails

  Scenario: Wrong current password blocks the change
    When I enter a wrong current password
    Then I see "Incorrect current password" and nothing changes

  Scenario: Forgot the Vault Password — use the recovery key
    When I unlock with the recovery key and set a new password
    Then the new password unlocks the vault and every note is intact

  Scenario: The recovery key is shown once
    When I dismiss the recovery key screen
    Then the key cannot be shown again

  Scenario: Regenerating the recovery key invalidates the old one
    When I regenerate it
    Then the old key fails and the new key unlocks

  @api
  Scenario: Password change is CAS-guarded
    When two clients change the password with the same expectedRev
    Then exactly one succeeds and the other gets 409 "vault-conflict"

  # ---------- rotation ----------

  @smoke
  Scenario: Rotate the Vault Key
    Given the vault also has 2 attachments
    When I run "Rotate Vault Key" to completion
    Then a "Save your recovery key" screen appears and must be acknowledged
    And gen increases by 1
    And every note header shows the new gen and still decrypts correctly
    And each attachment still displays

  Scenario: Interrupted rotation resumes
    Given I close the tab at about 50%
    When I reopen, unlock and resume
    Then already-rotated notes are skipped and the vault ends at a uniform gen

  Scenario: Mixed-generation vault is usable mid-rotation
    Given rotation was interrupted
    Then every note can still be opened

  Scenario: Old key cannot read new writes
    Given a device holding the old Vault Key
    When rotation completes
    Then it cannot decrypt newly written notes

  Scenario: Trusted devices are re-wrapped
    Then the current device remains trusted and other devices must re-pair
