# Covers: lib/crypto/device.ts, lib/crypto/devicePairing.ts, lib/crypto/keyring.ts
#   (trustThisDeviceWithPassword, unlockWithDeviceWrap, prepareSeparatePasswordChange,
#   unlockWithRecoveryKeyAndSetPassword, startRotation/rewrapNoteForRotation/rewrapAttachmentForRotation/
#   finishRotation), lib/crypto/vaultFile.ts#updateVaultWithRetry, store/vaultStore.ts (checkVault silent
#   unlock, unlockAndTrustDevice, addDeviceByCode, revokeDevice, recoverAndSetPassword),
#   components/vault/UnlockGate.tsx (UnlockForm, PairingOfferPanel, RecoveryReveal, RecoveryDoneNotice),
#   components/settings/{DevicesModal,VaultSecurityModal,SettingsPaneContent}.tsx, server/api/vault/route.ts,
#   server/api/media/route.ts (PATCH), lib/vaultChange.ts, lib/vaultWriteGuard.ts, lib/syncPause.ts,
#   hooks/useSyncLoop.ts (vault summary check), server/api/manifest/route.ts (vault summary).
#
# Runner notes for this file:
# - Settings opens from the gear button; the "Vault" group has the buttons "Devices" and "Vault Security".
#   It only appears once the account has a vault.
# - "browser A" / "browser B" = two separate browser contexts (separate IndexedDB) signed in to the SAME account.
# - A device identity lives in IndexedDB database "tinker-note-docs", object store "vault", key "devicePrivateKey"
#   ({deviceId, privateKey: CryptoKey, publicKey}). Device wraps live in .vault.json at wraps.devices[<deviceId>].
# - "the pairing code" matches /^[0-9a-f-]{36}:[A-Za-z0-9_-]{43}$/ (UUID ":" base64url 32-byte X25519 public key).
#   It is shown in a <code> element on the unlock gate, under "Or add this device from one that's already unlocked".
# - There is no "Lock" button. A reload locks the session unless this browser is a trusted device.
# - Password-change scenarios here are for a separate-password vault; the login-password variant
#   (PUT /api/auth/password) is in 03.
# - "a well-formed wrong recovery key" = "AAAA" repeated in 13 hyphenated groups.

@ui
Feature: Devices, Vault Password change, recovery key, and key rotation

  Background:
    Given I am signed in as an approved Google-style (separate-password) test user
    And the vault is unlocked and fully-enrolled with 5 notes
    # Devices and rotation behave the same for a login-password account (the password account from 03),
    # which is the only kind a runner without Google OAuth can create.

  # ---------- trusting this browser ----------

  @smoke
  Scenario: "Remember this device" enables silent unlock after reload
    Given I reload "/editor" and see the heading "Unlock your vault"
    When I tick "Remember this device — skip the password next time"
    And I enter the Vault Password and click "Unlock"
    Then the file tree is visible
    And .vault.json wraps.devices has one new entry with alg "X25519-HKDF-A256GCM", kind "browser", a label like "Chrome on Windows", pub, epk, iv, ct and createdAt
    When I reload "/editor"
    Then the file tree is visible without any "Unlock your vault" gate
    And Settings > "Devices" lists that entry with the badge "this device"

  Scenario: Wrong password with "Remember this device" adds nothing
    Given I see the unlock gate
    When I tick "Remember this device — skip the password next time" and unlock with a wrong password
    Then I see "Incorrect password"
    And .vault.json wraps.devices is unchanged

  Scenario: A vault check alone never registers a device wrap
    Given this browser is not trusted
    When I reload "/editor" several times without ticking "Remember this device"
    Then .vault.json wraps.devices is unchanged
    # Showing the gate does create a local IndexedDB identity (for the pairing code), but nothing on the server.

  Scenario: Losing the local device key falls back to the password prompt
    Given this browser is a trusted device
    When I delete the "devicePrivateKey" record from IndexedDB "tinker-note-docs" / "vault"
    And I reload "/editor"
    Then I see the heading "Unlock your vault"

  # ---------- pairing another browser ----------

  @smoke @two-clients
  Scenario: Pairing browser B from browser A enables silent unlock on B
    Given browser B is signed in and shows the heading "Unlock your vault" with the pairing code
    When browser A opens Settings > "Devices" and clicks "Add a device"
    And A pastes B's pairing code into the "deviceId:publicKey" field, types "Laptop B" into "Label (e.g. Sarah's laptop)" and the Vault Password into "Your Vault Password"
    And A clicks "Add device"
    Then .vault.json wraps.devices has an entry keyed by B's deviceId with label "Laptop B"
    When B clicks "I've added it — check again"
    Then B shows the file tree without entering a password
    And after B reloads it unlocks without a prompt
    # Adding a device re-proves the password on an already-unlocked session without moving its lock state
    # (keyring.trustThisDeviceWithPassword "reproof"), so A's app does not remount and the modal stays open.

  Scenario: An empty label defaults to "Paired device"
    When I add a device by code with the label left empty
    Then the new wraps.devices entry has label "Paired device"

  Scenario Outline: Malformed pairing code
    Given Settings > "Devices" > "Add a device" is open
    When I paste "<code>" into the "deviceId:publicKey" field and enter the Vault Password
    And I click "Add device"
    Then I see "Invalid pairing code"
    And .vault.json is unchanged
    And this browser stays unlocked

    Examples:
      | code                                        |
      | not-a-code                                  |
      | 11111111-2222-3333-4444-555555555555:AAAA   |
      | :AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA |

  Scenario: "Add device" needs both a code and a password
    Given Settings > "Devices" > "Add a device" is open
    When only the code is filled
    Then the button "Add device" is disabled

  Scenario: Wrong Vault Password while adding a device
    Given Settings > "Devices" > "Add a device" is open with a valid pairing code
    When I enter a wrong Vault Password and click "Add device"
    Then .vault.json is unchanged
    And the Devices modal stays open with the banner "Incorrect password" and the add form still filled
    And this browser stays unlocked and no "Unlock your vault" gate appears
    # Changed: a re-proof on an unlocked session no longer locks it (keyring.trustThisDeviceWithPassword).
    When I correct the password and click "Add device"
    Then the device is added and the form closes

  Scenario: Escape closes the Devices modal
    Given Settings > "Devices" is open
    When I press Escape
    Then the modal closes and focus is not trapped

  Scenario: Add-device form on a phone viewport
    Given the viewport is 375x667
    When I open Settings > "Devices" > "Add a device"
    Then every field and the "Add device" button are reachable by scrolling inside the modal (max-height 85vh) with no horizontal scroll

  Scenario: A pairing code carries no secret
    When I decode B's pairing code
    Then it yields a deviceId (UUID) and a 32-byte public key only

  Scenario: Device private key is non-extractable
    Given this browser has a device identity
    When I run crypto.subtle.exportKey("raw" or "pkcs8") on the stored privateKey in page context
    Then it throws an InvalidAccessError
    And privateKey.extractable is false

  # ---------- revoking ----------

  @two-clients
  Scenario: Revoking another device stops its silent unlock
    Given B is paired with label "Laptop B"
    When A opens Settings > "Devices" and clicks the "Revoke" button (title "Revoke") on "Laptop B"
    Then a confirm dialog says 'Revoke "Laptop B"? It will no longer be able to unlock this vault.'
    When A accepts it
    Then .vault.json wraps.devices no longer has B's deviceId
    When B reloads
    Then B shows the heading "Unlock your vault"

  @two-clients
  Scenario: A revoked device keeps its current session until it reloads
    Given B is paired and unlocked
    When A revokes B
    Then B can still open and decrypt notes until it reloads
    # By design: revoking removes future access only. Rotate the Vault Key to cut off a device that may have kept the key.

  Scenario: Dismissing the revoke confirm changes nothing
    When I click "Revoke" on a device and dismiss the confirm dialog
    Then .vault.json is unchanged

  Scenario: Revoking this browser locks it immediately
    Given this browser is trusted (badge "this device")
    When I revoke it and accept the confirm
    Then I see the heading "Unlock your vault"
    And the IndexedDB "devicePrivateKey" record is deleted, so the next pairing code shows a new deviceId

  @two-clients @api
  Scenario: Concurrent device additions do not lose a wrap
    When A and B each add a different device at the same moment
    Then .vault.json contains both wraps and rev increased by 2
    # Both go through updateVaultWithRetry, which re-applies a change on top of the record returned with a 409.

  @api
  Scenario: Raw vault writes are compare-and-swap
    Given "GET /api/vault" returns rev N
    When I "PUT /api/vault" twice with expectedRev N and a valid vault body
    Then the first response is 200 {ok: true, rev: N+1}
    And the second is 409 with error "vault-conflict" and the current record in "current"

  # ---------- password & recovery key (separate-password vault) ----------

  @smoke
  Scenario: Change the Vault Password
    When I open Settings > "Vault Security"
    And I fill "Current password" with the Vault Password, "New password" and "Confirm new password" with "new vault pass 123"
    And I click "Change password"
    Then I see "Password changed. No note was re-encrypted — this only rewrapped your Vault Key."
    And only .vault.json changed on disk (new kdf.salt, new wraps.password.ct, rev +1; no note or attachment file)
    And wraps.recovery.ct and wraps.devices are unchanged
    When I reload "/editor"
    Then the old Vault Password gives "Incorrect password" and "new vault pass 123" unlocks

  Scenario: Wrong current password blocks the change
    When I fill "Current password" with a wrong password and valid new passwords, and click "Change password"
    Then I see "Incorrect current password"
    And .vault.json is unchanged

  Scenario: New password validation
    When I type an 11-character "New password"
    Then I see "At least 12 characters."
    When I type a different "Confirm new password"
    Then I see "Passwords don't match."
    And the button "Change password" is disabled

  Scenario: Forgot the Vault Password — use the recovery key
    Given I reload "/editor" and see "Unlock your vault"
    When I click "Use recovery key instead"
    And I fill "XXXX-XXXX-XXXX-…" with the recovery key, "New Vault Password" and "Confirm new password" with "recovered vault 1"
    And I click "Reset & unlock"
    Then I see the heading "Vault Password reset" and "Your vault is unlocked with the new password you just set."
    When I click "Continue"
    Then every note is intact
    And .vault.json has a new wraps.password.ct, while wraps.recovery.ct is unchanged
    And after a reload "recovered vault 1" unlocks and the old password does not

  Scenario Outline: Bad recovery key on the unlock gate
    When I use "Use recovery key instead" with <key> and a valid new password
    Then I see "<message>"
    And .vault.json is unchanged

    Examples:
      | key                               | message                                         |
      | a well-formed wrong recovery key  | Incorrect recovery key                          |
      | "ABCD-EFGH"                       | recovery key must decode to 32 bytes (got 5)    |

  Scenario: The recovery key is shown once
    Given I dismissed the "Save your recovery key" screen with "Continue"
    Then no screen in Settings, "Devices" or "Vault Security" shows the recovery key again
    And .vault.json holds only wraps.recovery.ct, never the key itself

  @pending
  Scenario: Regenerating the recovery key alone
    # No standalone "regenerate recovery key" action exists; a new recovery key is only issued by Vault Key rotation (below).
    When I regenerate the recovery key
    Then the old key fails and the new key unlocks

  @two-clients
  Scenario: Concurrent password changes are last-writer-wins, not a conflict
    Given browsers A and B both have Vault Security open
    When A and B each change the password to a different new value
    Then both show "Password changed. No note was re-encrypted — this only rewrapped your Vault Key."
    And only the password from the change that finished last unlocks after a reload
    # updateVaultWithRetry re-applies the rewrap on a 409 instead of surfacing it.

  # ---------- rotation ----------

  @smoke
  Scenario: Rotate the Vault Key
    Given the vault also has 2 encrypted attachments and B is a paired device
    And I record gen (call it G) from .vault.json
    When I open Settings > "Vault Security" and click "Rotate Vault Key"
    And I enter the Vault Password in "Confirm your Vault Password to proceed" and click "Rotate"
    Then I see progress "Rewrapping notes… (n/5)" then "Rewrapping attachments… (n/2)" then "Finalizing…"
    And I see the heading "Save your recovery key" with a new recovery key, and "Continue" is disabled until I tick "I've saved this recovery key somewhere safe."
    And .vault.json gen is G+1
    And every note file is an envelope with "gen: G+1" and still decrypts in the editor
    And every .media.json entry with encryption has encryption.gen G+1 and its image still displays
    And the attachment ciphertext files are byte-identical to before (only the wrapped key changed)

  Scenario: Rotation replaces the recovery key
    Given I rotated the Vault Key and captured the new recovery key
    When I reload and try "Use recovery key instead" with the OLD recovery key
    Then I see "Incorrect recovery key"
    When I try the NEW recovery key with a new password
    Then I see the heading "Vault Password reset"

  Scenario: Rotation keeps the same Vault Password
    When I rotate the Vault Key and reload
    Then the same Vault Password unlocks
    And .vault.json kdf.salt is unchanged while wraps.password.ct changed

  @two-clients
  Scenario: Trusted devices are re-wrapped, not dropped
    Given browser B is a trusted device
    When A rotates the Vault Key
    Then .vault.json wraps.devices still has B's deviceId with the same pub and label but a new epk/ct
    And after B reloads it unlocks silently and decrypts the rotated notes

  Scenario: Wrong password at the confirm step
    When I click "Rotate Vault Key", enter a wrong password and click "Rotate"
    Then I see "Incorrect current password" and the password field again
    When I enter the correct password and click "Rotate"
    Then rotation finishes without re-walking the notes and shows "Save your recovery key"
    # Current behaviour: the password is checked only after every note and attachment was rewritten under
    # the new key (still held in this tab). Closing the tab at this point loses access to those notes.

  Scenario: Rotation skips plaintext notes
    Given the vault has enrollment.state "running" with 1 plaintext note
    When I rotate the Vault Key
    Then the plaintext note's bytes are unchanged

  @two-clients
  Scenario: A device holding the old key cannot read notes written after rotation
    Given browser B was unlocked before A rotated and has not reloaded
    When A finishes rotation and edits a note
    Then B fails to decrypt that note
    And after B reloads (silent unlock or password) it reads it

  @two-clients
  Scenario: A stale tab notices the rotation on its next sync and locks
    # hooks/useSyncLoop.ts compares GET /api/manifest's "vault" { gen, access } with the tab's vault and key gen
    # (lib/vaultChange.ts#vaultSummaryDiffers) and calls handleVaultChanged().
    Given browser B was unlocked before A rotated and is a trusted device
    When A finishes the rotation and B's sync loop runs (force a sync)
    Then B re-checks the vault and re-unlocks silently under the new gen
    And the manifest response B received had "vault": { "gen": G+1, "access": "zero-knowledge" }
    # An untrusted B shows "Unlock your vault" instead.

  @two-clients
  Scenario: A stale tab's unsynced edit survives the rotation
    Given browser B was unlocked before A rotated, and B has an unsaved-to-server edit "b-edit-77" in "a.md"
    When B's save or sync is refused with 409 "stale-vault"
    Then B's editor keeps "b-edit-77" and B does not show it as saved
    When B unlocks again
    Then "a.md" shows "b-edit-77" and, after the next sync, its on-disk envelope has "gen: G+1"
    # lib/vaultChange.ts decrypts unsynced notes with the old key while it is still in memory, then re-encrypts them under the new one.

  @api
  Scenario: Rewrapped notes are accepted while the vault is still on the old gen
    # The walk writes envelopes at gen G+1 before finishRotation bumps .vault.json to G+1; the guard accepts gen == vault.gen + 1.
    Given the vault is at gen G
    When I PUT "/api/files" with an envelope whose header has "gen: G+1"
    Then the response is 200
    When I PUT one with "gen: G-1" (G >= 2)
    Then the response is 409 "stale-vault"

  Scenario: The sync loop is paused during a rotation
    # VaultSecurityModal calls pauseSync() for the whole rotation (lib/syncPause.ts).
    Given I start a rotation and record every request while it runs
    Then no "GET /api/manifest" request is made from the sync loop until "Save your recovery key" appears
    And afterwards the sync loop resumes and the tab is not locked by its own rotation

  @two-clients
  Scenario: A device trusted during a rotation is not dropped
    # finishRotation is built from a fresh GET /api/vault, not this tab's cached copy.
    Given A starts a rotation
    When B (a new device) is trusted by C pairing it before A finishes
    Then after A finishes, .vault.json wraps.devices still has B's entry (re-wrapped to the new key) or A reports
      "Encryption settings changed on another device during the rotation. Try again." and nothing is half-applied

  @ui
  Scenario: The rotation wizard is not dismissed by Escape
    Given Settings > "Vault Security" is open
    When I press Escape
    Then the modal stays open (VaultSecurityModal has no Escape handler), so a rotation in progress is not abandoned by a stray key

  @pending
  Scenario: Interrupted rotation resumes
    # Not implemented safely: the new Vault Key exists only in the tab's memory (RotationSession in React state).
    # Closing the tab mid-walk leaves notes already rewritten under a key nobody has, and a later run would SKIP
    # them because their gen already equals the new gen. Do not run this against a vault you need.
    Given I close the tab at about 50%
    When I reopen, unlock and rotate again
    Then already-rotated notes are skipped and the vault ends at a uniform gen, all readable

  @pending
  Scenario: Mixed-generation vault is usable mid-rotation
    # The session keeps the old key until finishRotation, so notes already rewritten to the new gen cannot be
    # opened during the walk, and after an interrupted walk they cannot be opened at all.
    Given rotation was interrupted
    Then every note can still be opened

  @pending
  Scenario: Recycled notes are rotated
    # The rotation walk only lists the file tree and /api/media/list; encrypted notes in the recycle bin keep the
    # old gen and cannot be decrypted after rotation.
    Given an encrypted note is in the recycle bin
    When I rotate the Vault Key and restore that note
    Then it opens and decrypts
