@login-password
Feature: Email/password accounts and login-password recovery

  Background:
    Given NEXTAUTH_SECRET is set
    And a fresh vault dir

  # ---------- registration & login ----------

  @smoke @ui
  Scenario: Register a new account
    When I open "/register" and enter email "new@example.com", a folder name and a 12+ char password
    And I submit
    Then I am shown the recovery key
    And ".auth.json" holds an Argon2 hash of authProof, not the password
    And ".vault.json" has kekSource "login-password" and enrollment.state "done"

  @smoke @ui
  Scenario: Log in with a single password prompt
    Given the account "new@example.com" exists
    When I log in at "/login"
    Then I land on "/editor" already unlocked

  @ui
  Scenario: Wrong password gives a generic error
    When I log in with the wrong password
    Then I see a generic bad-credentials error

  @ui
  Scenario: The password never leaves the browser
    When I log in while capturing all network traffic
    Then no URL or body contains the plaintext password

  @ui
  Scenario: Registration blocks short passwords
    When I enter a password shorter than the minimum
    Then submit is blocked

  @api
  Scenario: Unknown email is indistinguishable from a known one
    When I POST "/api/auth/salt" for an unknown email twice
    Then both responses are 200 with identical kdf params
    When I POST "/api/auth/salt" for a registered email
    Then the response is 200 with the vault's real salt

  @api
  Scenario: Lockout after repeated failures
    When I submit 6 wrong authProofs for one email
    Then further attempts are refused until the lockout expires, even with the right proof

  @api
  Scenario: Per-IP rate limit
    When I POST "/api/auth/register" faster than the allowed rate
    Then I receive 429

  @api
  Scenario: Duplicate registration
    When I register an existing email
    Then the response is 409 and nothing is overwritten

  @api
  Scenario: Direct vault deletion is refused
    When I DELETE "/api/vault?rev=<rev>"
    Then the response is 400

  @ui
  Scenario: Disable encryption is unavailable
    When I open Vault Security
    Then the Disable section explains why it is unavailable

  # ---------- password change ----------

  @ui
  Scenario: Change password updates both files
    When I change the password with the correct old password
    Then ".auth.json" and ".vault.json" both change
    And the new password logs in and the old one does not

  @api
  Scenario: Wrong authProofOld is refused
    When I PUT "/api/auth/password" with a wrong authProofOld
    Then the response is 401 or 403 and nothing changes

  # ---------- forgot password (Phase 3.5) ----------

  @smoke @ui
  Scenario: Recover with the recovery key
    Given I am signed out
    When I click "Forgot password?" on "/login"
    And I enter the email, the recovery key and a new password
    Then I see a success message
    When I log in with the new password
    Then the vault unlocks and all notes are readable
    And the old password no longer works

  @ui
  Scenario: Wrong recovery key gives the generic error
    When I use a wrong recovery key
    Then I see the same error as for an unknown email
    And ".auth.json" is unchanged

  @ui
  Scenario: Unknown email gives the generic error
    When I use an email with no account
    Then I see the same generic error

  @ui
  Scenario: Separate-password accounts cannot use this flow
    When I use the email of a separate-password account
    Then I get the generic error

  @api
  Scenario: Challenge always has the same shape
    When I POST "/api/auth/recover/challenge" for an unknown email
    Then the response is 200 with challengeId, expiresAt, ephPub and vault

  @api
  Scenario: Forged proof is rejected
    Given a valid challenge
    When I POST "/api/auth/recover" with a random proof
    Then the response is 401 and ".auth.json" is unchanged

  @api
  Scenario: Expired challenge is rejected
    Given a challenge older than 120 seconds
    When I POST "/api/auth/recover"
    Then the response is rejected

  @api
  Scenario: Proof is bound to the exact change
    Given a valid proof for authProofNew A
    When I submit it with authProofNew B
    Then the response is 401

  @api
  Scenario: Failed proofs do not lock the owner out
    When I submit 10 forged proofs
    Then a normal login for the owner still works

  @api
  Scenario: Stale expectedRev
    When I submit a valid proof with an outdated expectedRev
    Then the response is 409 and nothing changes
