# Covers: components/vault/UnlockGate.tsx (CreateVaultForm, RecoveryReveal,
#   RecoveryDoneNotice, UnlockForm, PasswordField), store/vaultStore.ts,
#   lib/crypto/keyring.ts (createVault, unlock*, lock, auto-lock timer),
#   lib/crypto/recovery.ts, lib/crypto/vaultFile.ts, server/api/vault/route.ts,
#   lib/vaultStore.ts (create flag, tombstone), src/routes/EditorRoute.tsx, lib/vaultSkip.ts.
# Login-password accounts (/register, login, "Forgot password?") live in 03;
# trusted devices / pairing / password change in 04.
@ui
Feature: Vault creation, unlock and lock (separate-password account)

  # "separate-password test user": a signed-in session whose account has NO
  # .vault.json. With Google configured, use an approved Google user. Without
  # Google: register at /register, sign in, then delete "<user dir>/.vault.json"
  # on disk and reload. Keep that browser context's session — do NOT sign out:
  # the password login no longer works once the vault is replaced.
  # All UI strings below were verified in UnlockGate.tsx / vaultStore.ts.
  Background:
    Given a fresh vault dir
    And I am signed in as a separate-password test user

  # ---------- creation ----------

  @smoke
  Scenario: Create a vault and receive a recovery key
    Given the account has 3 plaintext notes written on disk
    When I open "/editor"
    Then I see the heading "Create your vault"
    When I fill the "Vault Password" and "Confirm" fields with the Vault Password
    And I click the button "Create vault"
    Then I see the heading "Save your recovery key"
    And the recovery key is shown in a <pre> matching /^[A-Z2-7]{4}(-[A-Z2-7]{1,4})+$/
    And "GET /api/vault" returns 200 with kekSource "separate-password", gen 1, rev 1
    And enrollment.state is "running"
    And the creating request was "PUT /api/vault" with body { vault, expectedRev: 0, create: true }
    And the vault has no "access" field and no "wraps.server" (a plain end-to-end vault)
    # Google/separate-password vaults start "running"; the 3 notes stay
    # plaintext until "Encrypt existing notes" runs (feature 05).

  Scenario: Recovery key must be acknowledged before continuing
    Given I am on the "Save your recovery key" screen
    Then the button "Continue" is disabled
    When I tick the checkbox "I've saved this recovery key somewhere safe."
    Then the button "Continue" is enabled
    When I click "Continue"
    Then the editor (sidebar file tree) is shown without asking for the password again

  Scenario: Copy button copies the recovery key
    Given I am on the "Save your recovery key" screen
    When I click the button "Copy"
    Then the button text changes to "Copied"
    And the clipboard holds the same string as the <pre>

  Scenario: Mismatched confirmation is rejected
    When I type the Vault Password in "Vault Password" and "something else12" in "Confirm"
    Then I see "Passwords don't match."
    And the button "Create vault" is disabled
    And "GET /api/vault" returns 404

  Scenario: Too-short password is rejected
    # MIN_PASSWORD_LENGTH is 12.
    When I enter the 11-character password "short-pass1" in both fields
    Then I see "At least 12 characters."
    And the button "Create vault" is disabled

  Scenario: The no-recovery warning is shown before creation
    Then I see "This is end-to-end encryption."
    And I see "There is no password reset."

  Scenario: The recovery-key screen says it is the only way back
    Given I am on the "Save your recovery key" screen of a plain end-to-end vault
    Then I see "This is the only way back into your vault if you forget your Vault Password."
    And I see "there is no server-side reset"

  Scenario: Creation starts above a previously deleted vault
    # Only reachable after "Disable encryption" removed a vault (feature 05); no tombstone on a fresh account.
    Given the user dir has ".vault-tombstone.json" with lastGen 4 and no ".vault.json"
    When I create a vault
    Then GET "/api/vault" returns gen 5 (the form read "minGen" from the 404 and passed it to createVault)

  Scenario: Create form keyboard flow
    When the "Create your vault" form first renders
    Then the "Vault Password" field has focus
    When I type the password, press Tab, type the same in "Confirm" and press Enter
    Then the form submits and "Save your recovery key" appears
    And pressing Tab never lands on the "Show password" toggles (tabIndex -1)

  Scenario: .vault.json holds no secrets
    Given I created a vault
    When I read ".vault.json" on disk
    Then it has rev 1, version 1, gen 1, kekSource "separate-password"
    And kdf has alg "argon2id", m 65536, t 3, p 1 and a non-empty salt
    And it contains wraps.password.ct, wraps.recovery.ct (both alg "AES-KW"), an empty wraps.devices
    And it contains identity.x25519Pub and identity.wrappedPriv.{iv,ct}
    And it does not contain the Vault Password or the recovery key (with or without hyphens)

  Scenario: Server failure while saving the new vault
    # Runner: make playwright route "PUT **/api/vault" abort; leave GET alone.
    Given "PUT /api/vault" requests fail at the network layer
    When I submit the creation form with a valid password
    Then I am back on "Create your vault" with an error banner
    And ".vault.json" does not exist on disk

  Scenario: Skip creating a vault
    When I click "Not now — keep using notes without encryption"
    Then the editor is shown without an unlock gate
    And ".app-state.json" on disk has "vaultEncryptionSkipped": true
    And after a reload the editor is still shown without "Create your vault"

  # ---------- unlock ----------

  @smoke
  Scenario: Unlock with the correct password
    Given a fully-enrolled vault with note "hello.md" containing "secret-phrase-123"
    When I load "/editor" in a new browser context with the same session cookie
    Then I see the heading "Unlock your vault"
    And no request to "/api/files" or "/api/manifest" has been made yet
    When I type the Vault Password into the field with placeholder "Vault Password"
    And I click the button "Unlock"
    Then the sidebar shows a file item "hello"
    And opening "hello" shows "secret-phrase-123"

  @smoke
  Scenario: Wrong password does not unlock
    Given a fully-enrolled vault
    When I enter "wrong password here" and click "Unlock"
    Then I see "Incorrect password" and still see "Unlock your vault"
    And no request to "/api/files" was made

  Scenario: Pressing Enter in the password field unlocks
    Given a locked vault
    When I type the Vault Password and press Enter
    Then the file tree is visible

  Scenario: A zero-knowledge vault never asks the server to unlock it
    Given a locked end-to-end vault and a trusted-device-less browser
    When I load "/editor" and record requests
    Then there is a GET /api/vault but no POST /api/vault/unlock
    And the unlock gate shows

  Scenario: Unlock gate on a phone viewport
    Given the viewport is 375x667 and a locked vault
    Then the "Vault Password" field, "Unlock" and "Use recovery key instead" are fully visible without horizontal scrolling
    And the on-screen keyboard does not hide the "Unlock" button (the page can scroll to it)

  Scenario: Unlock button is disabled until something is typed
    Given a locked vault
    Then the button "Unlock" is disabled
    When I type "x" in the "Vault Password" field
    Then the button "Unlock" is enabled

  Scenario: Recovery-key unlock always sets a new Vault Password
    # The UI has no "unlock with recovery key only" path: recovery mode needs a
    # new password too (keyring.unlockWithRecoveryKeyAndSetPassword).
    Given a fully-enrolled vault
    When I click "Use recovery key instead"
    Then I see "Recovery replaces your Vault Password — enter your recovery key and choose a new one together."
    When I enter the recovery key in the field with placeholder "XXXX-XXXX-XXXX-…"
    And I enter "new vault password 2" in "New Vault Password" and "Confirm new password"
    And I click "Reset & unlock"
    Then I see the heading "Vault Password reset"
    When I click "Continue"
    Then the file tree is visible
    And after a reload the old Vault Password gives "Incorrect password"
    And "new vault password 2" unlocks
    And ".vault.json" on disk has a new kdf.salt and wraps.password.ct, and the same wraps.recovery.ct

  Scenario: Recovery key is case- and hyphen-insensitive
    Given a fully-enrolled vault
    When I recover using the recovery key lower-cased with all hyphens removed
    Then I see the heading "Vault Password reset"

  Scenario: Well-formed but wrong recovery key is rejected
    Given a fully-enrolled vault
    When I recover using a different, freshly generated 52-character recovery key
    Then I see "Incorrect recovery key" and remain on "Unlock your vault"
    And ".vault.json" on disk is unchanged

  Scenario: Malformed recovery key is rejected
    # "Recovery failed. Please try again." is the login-password message (03).
    # For separate-password the raw parser error is shown (UX gap, see report).
    Given a fully-enrolled vault
    When I recover using "AAAA-BBBB-CCCC-DDDD" with a valid new password
    Then I see an error banner containing "recovery key must decode to 32 bytes"
    And I remain on "Unlock your vault" and ".vault.json" on disk is unchanged

  Scenario: Recovery form validation
    Given I am in recovery mode
    When I enter the recovery key and an 11-character new password
    Then I see "At least 12 characters." and "Reset & unlock" is disabled
    When I enter a 12+ character new password and a different confirmation
    Then I see "Passwords don't match." and "Reset & unlock" is disabled
    When I click "Use Vault Password instead"
    Then the field with placeholder "Vault Password" is shown and empty

  Scenario: Notes on disk are ciphertext
    Given a fully-enrolled vault with note "hello.md" containing "secret-phrase-123"
    When I read "hello.md" on disk
    Then it is an envelope and does not contain "secret-phrase-123"

  # ---------- lock ----------

  # The store has lock() but no component calls it: there is no Lock button in
  # Settings, Vault Security or the header.
  @pending
  Scenario: Manual lock
    Given I am unlocked
    When I lock the vault from Settings
    Then I see the unlock gate
    And no note content is visible in the DOM

  Scenario: A page reload locks the vault on an untrusted device
    Given I am unlocked and "Remember this device — skip the password next time" was NOT ticked
    When I reload
    Then I see the heading "Unlock your vault"
    And no note content is visible in the DOM

  # keyring.armAutoLock() exists but nothing ever calls it, so the idle timer
  # is never armed (only vaultConversion.ts calls touchActivity()).
  @pending
  Scenario: Auto-lock after idle
    Given I am unlocked
    When the idle timeout elapses with no activity
    Then the heading "Unlock your vault" reappears
    And open tabs no longer show note content

  # ---------- misc gate states ----------

  Scenario: Show/Hide password toggle
    Given a locked vault
    When I click the button named "Show password"
    Then the "Vault Password" input has type "text"
    When I click the button named "Hide password"
    Then the "Vault Password" input has type "password"

  Scenario: Vault check fails at load
    # Runner: route "GET **/api/vault" to respond 500 (the page itself must load).
    Given "GET /api/vault" responds 500
    When I load "/editor"
    Then I see the heading "Couldn't reach your vault" and a "Retry" button
    And I do not see "Create your vault"
    When the route is restored and I click "Retry"
    Then I see "Unlock your vault" (or "Create your vault" if none exists)

  # ---------- API: .vault.json compare-and-swap ----------

  @api
  Scenario: GET without a vault
    When I GET "/api/vault" for an account with no vault
    Then the response is 404 with error "No vault has been created for this account"
    And the body has "minGen" 1 (higher if a deleted vault left a tombstone)

  @api
  Scenario: Creating needs "create": true
    Given an account with no vault
    When I PUT "/api/vault" with { vault, expectedRev: 0 } and no "create"
    Then the response is 409 with error "no-vault" and ".vault.json" does not exist
    When I PUT it again with "create": true
    Then the response is 200 { ok: true, rev: 1 }

  @api
  Scenario: Updating a vault that no longer exists is refused
    Given an account with no vault
    When I PUT "/api/vault" with { vault, expectedRev: 2, create: true }
    Then the response is 409 with error "no-vault" (create only applies with expectedRev 0)
    And ".vault.json" does not exist

  @api
  Scenario: Re-creating over an existing vault is refused
    Given a vault exists at rev 1
    When I PUT "/api/vault" with { vault, expectedRev: 0 }
    Then the response is 409 with error "vault-conflict" and current.rev 1
    And ".vault.json" on disk is unchanged

  @api
  Scenario: Successful update bumps rev
    Given a vault exists at rev 1
    When I PUT "/api/vault" with the same vault and expectedRev 1
    Then the response is 200 { ok: true, rev: 2 }
    And ".vault.json" on disk has rev 2

  @api
  Scenario: Stale rev from a second client is refused
    Given a vault at rev 2 that client A read at rev 1
    When client A PUTs "/api/vault" with expectedRev 1
    Then the response is 409 "vault-conflict" whose current.rev is 2

  @api
  Scenario Outline: Malformed PUT bodies are rejected without touching disk
    When I PUT "/api/vault" with <body>
    Then the response is 400 with error "<error>"
    And ".vault.json" on disk is unchanged

    Examples:
      | body                                        | error                                                        |
      | a valid vault and no expectedRev            | expectedRev must be a non-negative integer                    |
      | a valid vault and expectedRev -1            | expectedRev must be a non-negative integer                    |
      | the vault with version 2                    | version must be 1                                             |
      | the vault with kekSource "none"             | kekSource must be "separate-password" or "login-password"     |
      | the vault with wraps.recovery.alg "RSA"     | invalid wraps.recovery                                        |
      | the vault with enrollment.state "paused"    | invalid enrollment                                            |
      | the vault with enrollment.direction "up"    | invalid enrollment.direction                                  |
      | a valid expectedRev and no "vault"          | body must be an object                                        |
    # Note: wraps.recovery may be omitted entirely (it is optional) — that is accepted.

  # server/api/vault/route.ts PUT calls request.json() and destructures it without a guard, so a non-JSON body
  # or the JSON literal null falls through to the generic catch (500), not a 400. Unconfirmed; run to see.
  @api @pending
  Scenario: A malformed PUT body is a 400
    When I PUT "/api/vault" with the text "not json" (or the JSON literal null)
    Then the response is 400, not 500
    And ".vault.json" on disk is unchanged

  @api
  Scenario: Unauthenticated access
    When I GET "/api/vault" without a session cookie
    Then the response is 401
