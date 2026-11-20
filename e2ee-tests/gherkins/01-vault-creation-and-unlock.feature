@ui
Feature: Vault creation, unlock and lock (Google / separate-password account)

  Background:
    Given a fresh vault dir
    And I am signed in as an approved Google-style (separate-password) test user

  # ---------- creation ----------

  @smoke
  Scenario: Create a vault and receive a recovery key
    Given the account has 3 plaintext notes
    When I open "/editor"
    Then I see the heading "Create your vault"
    When I enter the Vault Password and the same confirmation
    And I submit
    Then I see the heading "Save your recovery key"
    And a recovery key matching /^[A-Z0-9]{4}(-[A-Z0-9]{4})+$/ is shown
    And "GET /api/vault" returns 200 with kekSource "separate-password"
    And enrollment.state is "running"

  Scenario: Recovery key must be acknowledged before continuing
    Given I am on the "Save your recovery key" screen
    Then the Continue button is disabled
    When I tick the acknowledgement
    Then the Continue button is enabled

  Scenario: Mismatched confirmation is rejected
    When I enter the Vault Password and a different confirmation
    Then I cannot submit
    And "GET /api/vault" returns 404

  Scenario: Too-short password is rejected
    When I enter a 5-character password in both fields
    Then I cannot submit

  Scenario: .vault.json holds no secrets
    Given I created a vault
    When I read ".vault.json" on disk
    Then it contains kdf.salt, wraps.password.ct, wraps.recovery.ct and identity.x25519Pub
    And it does not contain the Vault Password or the recovery key

  Scenario: Server unreachable during creation
    Given the server is stopped
    When I submit the creation form
    Then I see an error and no vault exists

  # ---------- unlock ----------

  @smoke
  Scenario: Unlock with the correct password
    Given a fully-enrolled vault with note "hello.md" containing "secret-phrase-123"
    When I load "/editor" in a new browser context
    Then I see the heading "Unlock your vault"
    When I enter the Vault Password and submit
    Then the file tree shows "hello.md"
    And opening "hello.md" shows "secret-phrase-123"

  @smoke
  Scenario: Wrong password does not unlock
    Given a fully-enrolled vault
    When I enter "wrong password here" and submit
    Then I see "Incorrect password" and still see "Unlock your vault"
    And no request to "/api/files" returned note content

  Scenario: Unlock with the recovery key
    Given a fully-enrolled vault
    When I choose recovery-key unlock, enter the recovery key and submit
    Then the file tree is visible

  Scenario: Invalid recovery key is rejected
    When I choose the recovery-key option
    And I enter "AAAA-BBBB-CCCC-DDDD" with a new password and its confirmation
    Then I see "Recovery failed. Please try again." and remain locked

  Scenario: Notes on disk are ciphertext
    Given a fully-enrolled vault with note "hello.md" containing "secret-phrase-123"
    When I read "hello.md" on disk
    Then it is an envelope and does not contain "secret-phrase-123"

  # KNOWN GAP: the app has no manual "Lock" control (tester A searched Settings
  # and Vault Security). Until one exists, a reload is the only way to lock.
  @pending
  Scenario: Manual lock
    Given I am unlocked
    When I lock the vault from Settings
    Then I see the unlock gate
    And no note content is visible in the DOM

  Scenario: A page reload locks the vault
    Given I am unlocked
    When I reload
    Then I see the unlock gate
    And no note content is visible in the DOM

  Scenario: Auto-lock after idle
    Given the idle timeout elapses with no activity
    Then the unlock gate reappears

  Scenario: Reload on an untrusted device stays locked
    Given I am unlocked and this device is not trusted
    When I reload
    Then I see the unlock gate

  Scenario: Show/Hide password toggle
    When I click "Show password"
    Then the field type is "text"
    When I click "Hide password"
    Then the field type is "password"

  Scenario: Server unreachable at load
    Given the server is stopped
    When I load "/editor"
    Then I see "Couldn't reach your vault" with a retry button

  @api
  Scenario: Re-creating over an existing vault is refused
    Given a vault exists at rev 1
    When I PUT "/api/vault" with expectedRev 0
    Then the response is 409 "vault-conflict" including the current vault
