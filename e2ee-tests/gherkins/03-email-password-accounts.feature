# Covers: lib/authStore.ts, lib/rateLimit.ts, lib/auth.ts (CredentialsProvider + signIn callback),
#   server/api/auth/{salt,register,password,recover,recover/challenge}/route.ts, lib/recoverChallenge.ts,
#   lib/passwordReset.ts, lib/crypto/{loginRecovery,recoverProof}.ts, lib/crypto/keyring.ts
#   (createVault 'login-password', deriveLoginCredential, unlockWithDerivedKek, preparePasswordChange,
#   recoverLoginPassword), components/register/RegisterClient.tsx, components/login/{LoginClient,
#   RecoverPasswordForm}.tsx, components/settings/{VaultSecurityModal,EncryptionSection}.tsx,
#   server/api/vault/route.ts (DELETE), store/vaultStore.ts#recoverAndSetPassword,
#   lib/authStore.ts (withAuthStoreLock), lib/vaultStore.ts (create flag), lib/atomicWrite.ts.
# (Server-managed registration, /reset and POST /api/auth/server-key are covered in 07.)
#
# Runner notes for this file:
# - "the password account" = email "new@example.com", folder name "new", password = the Vault Password,
#   registered through "/register" and then approved (set "approval": "approved" for it in
#   ORGANIZER_DIR/.users.json; no restart needed). Unless a scenario says otherwise it exists and is approved.
# - Files: ".auth.json" and ".users.json" live at the ORGANIZER_DIR root (not in the user dir);
#   ".vault.json" lives at ORGANIZER_DIR/new/.vault.json.
# - Rate limits are in-memory per process and keyed on the first X-Forwarded-For entry (or "unknown").
#   Give every @api scenario "a unique client IP" (its own X-Forwarded-For value) so buckets don't leak
#   between scenarios; for @ui scenarios set it via the browser context's extraHTTPHeaders. The register
#   limit (10 per hour per IP) is easy to exhaust in a full run.
# - "/register" field labels are not bound to their inputs; locate inputs by name:
#   input[name="username"] (Email), the "Name (optional)" text input, the "Folder name" text input,
#   input[name="new-password"], input[name="new-password-confirm"].
# - "/login": email placeholder "Email", password placeholder "Password", submit button exactly "Sign in"
#   (do not confuse with "Sign in with Google" or the small "SIGN IN" caption).
# - Steps that need a valid authProof or recover proof outside the browser use "the auth helper": a bun
#   script that imports lib/crypto/keyring.ts and calls deriveLoginCredential / preparePasswordChange /
#   recoverLoginPassword, printing the JSON payload. Never send a plaintext password to any endpoint.
# - "a well-formed wrong recovery key" = "AAAA" repeated in 13 hyphenated groups (decodes to 32 bytes).
#   A malformed key (wrong length / digits 0,1,8,9) fails earlier with a different message.

@login-password
Feature: Email/password accounts and login-password recovery

  Background:
    Given NEXTAUTH_SECRET is set
    And a fresh vault dir

  # ---------- registration ----------

  @smoke @ui
  Scenario: Register a new account
    When I open "/register"
    Then I see the heading "Create your <appName> account"
    When I enter email "new@example.com"
    Then the "Folder name" input is prefilled with "new"
    When I enter the Vault Password in input[name="new-password"] and input[name="new-password-confirm"]
    And I click the button "Create account"
    Then I see the heading "Save your recovery key" and capture the recovery key
    And ORGANIZER_DIR/.auth.json has key "new@example.com" with authAlg "argon2id", authHash starting "$argon2id$", failedAttempts 0 and lockedUntil null
    And no file under ORGANIZER_DIR contains the Vault Password
    And ORGANIZER_DIR/new/.vault.json has rev 1, gen 1, kekSource "login-password", enrollment.state "done" and kdf {alg "argon2id", m 65536, t 3, p 1}
    And ORGANIZER_DIR/.users.json has an entry for "new@example.com" with folderName "new" and approval "pending"

  @ui
  Scenario: A freshly registered account lands on the pending-approval notice
    Given I registered "new@example.com" and I am on the "Save your recovery key" screen
    Then the button "Continue" is disabled
    When I tick "I've saved this recovery key somewhere safe."
    And I click "Continue"
    Then the URL is "/login?error=PendingApproval"
    And I see "Your account is pending admin approval. You'll be able to sign in once approved."

  @ui
  Scenario: Registration form blocks invalid input client-side
    When I open "/register"
    And I enter an 11-character password
    Then I see "At least 12 characters."
    And the button "Create account" is disabled
    When I enter a 12+ character password and a different confirmation
    Then I see "Passwords don't match."
    And the button "Create account" is disabled
    When I set the folder name to "-bad-"
    Then the button "Create account" is disabled
    And no request to "POST /api/auth/register" was sent

  @ui
  Scenario: Duplicate email is refused without overwriting anything
    Given the password account exists
    And I record the bytes of ORGANIZER_DIR/.auth.json and ORGANIZER_DIR/new/.vault.json
    When I register "new@example.com" again with folder name "other" and any valid password
    Then I see "Account already exists for this email."
    And both recorded files are byte-identical
    And no directory ORGANIZER_DIR/other exists

  @ui
  Scenario: Duplicate folder name is refused
    Given the password account exists
    When I register "second@example.com" with folder name "new"
    Then I see "That folder name is already taken."

  @ui
  Scenario: The register page says the notes are always encrypted
    # RegisterClient.tsx: intro "Your notes are always encrypted. Your password is also your Vault Password …";
    # NoRecoveryWarning lead "End-to-end encrypted: only your devices can read your notes."
    # The "How your notes are protected" radio group only renders when POST /api/auth/server-key answers 200,
    # i.e. when the server has SERVER_VAULT_KEY — the default test server does not.
    When I open "/register"
    Then I see "Your notes are always encrypted."
    And I see "End-to-end encrypted: only your devices can read your notes."
    And I see "There is no password reset."
    And I do not see "How your notes are protected" and there is no input[name="protection"]

  @ui
  Scenario: Register and login forms are keyboard-operable with password-manager hints
    When I open "/register" and press Tab through the form
    Then focus moves Email, Name, Folder name, password, confirm, "Create account", and the show/hide toggles are skipped (tabIndex -1)
    And the email input has autocomplete "username" and both password inputs "new-password"
    When I fill valid values and press Enter in the confirm field
    Then the form submits (heading "Save your recovery key")
    When I open "/login", fill both fields and press Enter in the password field
    Then the form submits and the email input has autocomplete "username", the password input "current-password"

  @ui
  Scenario: Register page fits a phone viewport
    Given the viewport is 375x667
    When I open "/register"
    Then the form and "Create account" are fully visible without horizontal scrolling

  @api
  Scenario Outline: Register validation errors
    Given a captured registration body (the JSON of a successful "POST /api/auth/register" from the UI)
    When I POST it to "/api/auth/register" with <change>
    Then the response is 400 with error "<error>"
    And ORGANIZER_DIR/.users.json is unchanged

    Examples:
      | change                                       | error                                                      |
      | email "not-an-email"                         | A valid email is required                                  |
      | folderName "-x-"                             | Folder name must be 2–32 chars, lowercase letters/digits/dashes. |
      | authProof removed                            | authProof required                                         |
      | vault.kekSource "separate-password"          | vault.kekSource must be 'login-password' for registration  |
      | a body that is not JSON                      | Invalid JSON                                               |

  @api
  Scenario: Register rate limits
    Given a unique client IP
    When I POST "/api/auth/register" 11 times within an hour from that IP (any bodies)
    Then the 11th response is 429 with error "Too many requests"
    Given another unique client IP
    When I POST 6 valid-shaped registrations for the same new email within an hour
    Then the 6th response is 429 with error "Too many requests"
    # The per-email bucket (5/hour) is only checked after body validation passes; invalid bodies cost only the IP budget.

  # ---------- login ----------

  @smoke @ui
  Scenario: Log in with a single password prompt
    Given the password account exists and is approved
    When I open "/login", enter "new@example.com" and the Vault Password, and click "Sign in"
    Then I land on "/editor" with the file tree visible
    And I never see the heading "Unlock your vault"
    And the network log shows "POST /api/auth/salt" before "POST /api/auth/callback/credentials"

  @ui
  Scenario: After a reload the login password unlocks the vault gate
    Given I am logged in as the password account
    When I reload "/editor"
    Then I see the heading "Unlock your vault"
    When I enter the Vault Password in the "Vault Password" field and click "Unlock"
    Then the file tree is visible

  @ui
  Scenario: Wrong password and unknown email give the same generic error
    When I log in as "new@example.com" with a wrong password
    Then I see "Incorrect email or password."
    And ORGANIZER_DIR/.auth.json shows failedAttempts 1 for "new@example.com"
    When I log in as "nobody@example.com" with any password
    Then I see "Incorrect email or password."
    And ORGANIZER_DIR/.auth.json has no key "nobody@example.com"

  @ui
  Scenario: The password never leaves the browser
    When I log in as the password account while capturing all network traffic
    Then no request URL, header or body contains the Vault Password
    And the credentials request carries an "authProof" field (43-char base64url) instead

  @ui
  Scenario Outline: Approval state decides whether a correct password signs in
    Given the password account has approval "<approval>" in ORGANIZER_DIR/.users.json
    When I log in with the correct password
    Then I see "<message>"
    And I stay on "/login"
    And ORGANIZER_DIR/.auth.json shows failedAttempts 0

    Examples:
      | approval | message                                                                  |
      | pending  | Your account is pending admin approval. You’ll be able to sign in once approved. |
      | rejected | Access denied. Contact the admin if you think this is a mistake.          |
    # The pending message in the form uses a typographic apostrophe (U+2019); the "?error=PendingApproval"
    # banner uses a plain one.

  @ui
  Scenario: Five failures lock the account for 30 seconds, even against the right password
    When I log in with a wrong password 5 times
    Then ORGANIZER_DIR/.auth.json shows failedAttempts 5 and lockedUntil about 30 seconds from now
    When I log in with the correct password before lockedUntil
    Then I see "Incorrect email or password."
    And failedAttempts is still 5
    When I wait until lockedUntil has passed and log in with the correct password
    Then I land on "/editor"
    And failedAttempts is 0 and lockedUntil is null
    # The UI does not say the account is locked; it shows the generic error.

  @ui
  Scenario: Lockout escalates exponentially and is capped at 30 minutes
    Given failedAttempts is 5 and the 30 s lockout has expired
    When I fail once more
    Then failedAttempts is 6 and lockedUntil is about 60 s from now
    And each later failure after expiry doubles it (120 s, 240 s, …) up to a cap of 1800 s
    # Shortcut: edit failedAttempts/lockedUntil in ORGANIZER_DIR/.auth.json directly instead of waiting.

  @api
  Scenario: Lockout survives a server restart
    Given ORGANIZER_DIR/.auth.json shows lockedUntil in the future for "new@example.com"
    When I restart the server
    Then logging in with the correct password still fails until lockedUntil

  @api
  Scenario: Parallel wrong logins are all counted
    # lib/authStore.ts serializes every .auth.json read-modify-write (withAuthStoreLock); before it, parallel
    # attempts each wrote back the store as they had read it and lost counter updates.
    Given a unique client IP per request and failedAttempts 0 for "new@example.com"
    When I fire 4 wrong-password credential sign-ins for it simultaneously
    Then ORGANIZER_DIR/.auth.json shows failedAttempts exactly 4 and lockedUntil null

  @api
  Scenario: A login racing a password change does not undo it
    Given I am logged in as the password account
    When I PUT a valid "/api/auth/password" change while 3 wrong-password sign-ins for the same email run at the same time
    Then the change response is 200
    And ORGANIZER_DIR/.auth.json holds the NEW authHash (the old one was not written back)
    And logging in with the new password succeeds once any lockout has passed

  @api
  Scenario: A correct login with failedAttempts 0 does not rewrite .auth.json
    Given failedAttempts is 0 and lockedUntil is null
    When I log in with the correct password
    Then ORGANIZER_DIR/.auth.json is byte-identical and its mtime did not change

  # ---------- salt endpoint ----------

  @api
  Scenario: Salt for an unknown email is a deterministic decoy
    Given a unique client IP
    When I POST "/api/auth/salt" with {"email":"nobody@example.com"} twice
    Then both responses are 200 with identical bodies {alg "argon2id", salt, m 65536, t 3, p 1}
    And the salt is a 22-character base64url string
    When I POST {"email":" Nobody@Example.com "}
    Then the body is identical (emails are trimmed and lowercased)
    When I POST {"email":"other@example.com"}
    Then the salt differs

  @api
  Scenario: Salt for a real account is the vault's salt, whatever its approval state
    Given the password account exists with approval "pending"
    When I POST "/api/auth/salt" with {"email":"new@example.com"}
    Then the response is 200 and salt equals kdf.salt in ORGANIZER_DIR/new/.vault.json

  @api
  Scenario: Salt endpoint validation and rate limit
    Given a unique client IP
    When I POST "/api/auth/salt" with {}
    Then the response is 400 with error "email required"
    When I POST "/api/auth/salt" 30 more times within 60 seconds
    Then the last response is 429 with error "Too many requests"

  # ---------- Vault Security for a login-password account ----------

  @api
  Scenario: Deleting the vault is refused for a login-password account
    Given I am logged in as the password account
    When I DELETE "/api/vault?rev=<current rev from GET /api/vault>"
    Then the response is 400 with error "Encryption cannot be disabled for an email/password account — its login depends on the vault."
    And ORGANIZER_DIR/new/.vault.json still exists
    # A stale or missing rev is checked first and returns 409 "vault-conflict" instead.

  @ui
  Scenario: Disable encryption is not offered
    Given I am logged in as the password account
    When I open Settings > "Vault Security"
    Then I see the section heading "Disable encryption"
    And I see "Not available for email/password accounts: your password is also how you sign in, and signing in depends on the vault."
    And there is no "Disable encryption…" button

  # ---------- password change ----------

  @smoke @ui
  Scenario: Change password updates both files
    Given I am logged in as the password account
    And I record kdf.salt and wraps.password.ct from .vault.json and authHash from .auth.json
    When I open Settings > "Vault Security"
    And I fill "Current password" with the Vault Password and "New password" / "Confirm new password" with "new password 12345"
    And I click "Change password"
    Then I see "Password changed. No note was re-encrypted — this only rewrapped your Vault Key."
    And .vault.json has a new kdf.salt, a new wraps.password.ct and rev +1
    And .auth.json has a new authHash, failedAttempts 0
    And no note file's bytes changed
    When I sign out and log in with "new password 12345"
    Then I land on "/editor" and every note decrypts
    When I sign out and log in with the old Vault Password
    Then I see "Incorrect email or password."

  @ui
  Scenario: Wrong current password is caught in the browser
    Given I am logged in as the password account
    When I change the password with a wrong "Current password"
    Then I see "Incorrect current password"
    And no "PUT /api/auth/password" request was sent
    And failedAttempts in .auth.json is unchanged

  @api
  Scenario: Wrong authProofOld is refused and counts toward lockout
    Given I am logged in as the password account
    When I PUT "/api/auth/password" with a well-formed body whose authProofOld is wrong
    Then the response is 401 with error "Incorrect current password"
    And .vault.json and authHash are unchanged
    And failedAttempts for "new@example.com" increased by 1

  @api
  Scenario: Password change request validation and auth
    When I PUT "/api/auth/password" without a session
    Then the response is 401
    Given I am logged in as the password account
    When I PUT it with kdf.alg "scrypt" (or without expectedRev, or passwordWrap.alg not "AES-KW")
    Then the response is 400 with error "Malformed request"

  @api
  Scenario: Password change with a stale expectedRev
    Given I am logged in as the password account
    And the auth helper produced a valid preparePasswordChange payload
    When I PUT "/api/auth/password" with that payload and expectedRev one lower than the current rev
    Then the response is 409 with error "vault-conflict" and a "current" vault record
    And authHash in .auth.json is unchanged

  @api @manual
  Scenario: An .auth.json write failure rolls the vault back
    # Needs an OS-level fault: make the ORGANIZER_DIR root read-only (chmod a-w, Linux/macOS) while the user dir stays writable.
    Given I record kdf.salt and wraps.password.ct from .vault.json
    And the ORGANIZER_DIR root is not writable
    When I PUT a valid "/api/auth/password" change
    Then the response is 500 with error "Password change failed"
    And .vault.json has rev +2 but kdf.salt and wraps.password.ct equal the recorded values
    And the old password still logs in after restoring write permission

  # ---------- forgot password (Phase 3.5) ----------

  @smoke @ui
  Scenario: Recover with the recovery key from the login page
    Given I am signed out
    When I open "/login" and click "Forgot password?"
    Then I see "Enter your email, the recovery key you saved when you created your account, and a new password."
    When I fill "Email", "Recovery key", "New password" and "Confirm new password" with the account email, the recovery key and "recovered pass 12345"
    And I click "Reset password and sign in"
    Then I land on "/editor" already unlocked, with no "Unlock your vault" gate
    And every note decrypts
    And .vault.json has a new kdf.salt and wraps.password.ct, while wraps.recovery.ct is unchanged
    When I sign out and log in with the old Vault Password
    Then I see "Incorrect email or password."
    # Make sure the account is approved first; there is no separate success message.

  @ui
  Scenario: The recovery key still works after a recovery
    Given I recovered the account once with the recovery key
    When I recover it again with the same recovery key and another new password
    Then I land on "/editor" unlocked
    # Recovery rewraps only the password; it does not rotate the recovery key.

  @ui
  Scenario: Wrong recovery key and unknown email give the same message
    Given I record the bytes of .auth.json and .vault.json
    When I submit "Forgot password?" for "new@example.com" with a well-formed wrong recovery key
    Then I see "Email or recovery key is incorrect."
    When I submit it for "nobody@example.com" with the real recovery key
    Then I see "Email or recovery key is incorrect."
    And both recorded files are byte-identical
    And no "POST /api/auth/recover" request was sent (the failure happens in the browser)

  @ui
  Scenario: A malformed recovery key gives the generic failure
    When I submit "Forgot password?" with recovery key "not-a-key"
    Then I see "Recovery failed. Please try again."

  @ui
  Scenario: Recovery form blocks invalid new passwords
    When I open "Forgot password?" and type an 11-character new password
    Then I see "At least 12 characters."
    And the button "Reset password and sign in" is disabled
    When I type a different confirmation
    Then I see "Passwords don't match."
    When I click "Back to sign in"
    Then I see the "Sign in" button again

  @ui
  Scenario: Recovering a pending account resets the password but cannot sign in
    Given the password account has approval "pending"
    When I complete "Forgot password?" with the recovery key and a new password
    Then I see "Your password was reset, but sign-in failed. Go back and sign in with your new password."
    And .vault.json has a new wraps.password.ct

  @ui
  Scenario: Recovery from the unlock gate also resets the login password
    Given I am logged in as the password account and reloaded "/editor"
    When I click "Use recovery key instead"
    And I fill the "XXXX-XXXX-XXXX-…" field with the recovery key, "New Vault Password" and "Confirm new password"
    And I click "Reset & unlock"
    Then I see the heading "Vault Password reset"
    And I see "This is also your new login password — use it the next time you sign in."
    And the network log shows "POST /api/auth/recover/challenge" then "POST /api/auth/recover" returning 200
    When I click "Continue"
    Then the file tree is visible

  @manual
  Scenario: Separate-password (Google) accounts get the decoy
    # Needs a real Google sign-in to create a separate-password vault.
    When I submit "Forgot password?" with the email and real recovery key of a Google separate-password account
    Then I see "Email or recovery key is incorrect."
    And that account's .vault.json is unchanged

  @api
  Scenario: Challenge for an unknown email has the real shape
    Given a unique client IP
    When I POST "/api/auth/recover/challenge" with {"email":"nobody@example.com"}
    Then the response is 200 with challengeId (22-char base64url), expiresAt (about now + 120000 ms), ephPub (43 chars)
    And vault has rev, gen, recoveryCt (54 chars), identity.x25519Pub (43 chars), identity.wrappedPriv {iv (16 chars), ct (64 chars)}
    When I POST the same email again
    Then vault.recoveryCt and vault.identity are identical, while challengeId differs
    # Field lengths match a real account's challenge; compare against one for "new@example.com".
    And vault.rev is an integer from 1 to 12 and vault.gen is 1 or 2, the same on every request for that email (not a constant 1/1)
    # lib/recoverChallenge.ts draws these from the decoy HMAC so a real vault's grown counters don't mark real accounts.

  @api
  Scenario: Challenge validation
    Given a unique client IP
    When I POST "/api/auth/recover/challenge" with {}
    Then the response is 400 with error "email required"

  @api
  Scenario: Forged proof is rejected without touching the account
    Given a unique client IP
    And a challenge for "new@example.com"
    When I POST "/api/auth/recover" with that challenge and a random 43-char proof
    Then the response is 401 with error "Recovery failed"
    And .auth.json and .vault.json are byte-identical to before

  @api
  Scenario: Malformed recover requests
    Given a unique client IP
    When I POST "/api/auth/recover" with a body missing proof (or with kdf.alg "scrypt", or no email)
    Then the response is 400 with error "Malformed request"

  @api
  Scenario: Expired challenge is rejected
    Given the auth helper produced a valid recover payload for a challenge
    When I wait 121 seconds and POST it to "/api/auth/recover"
    Then the response is 401 with error "Recovery failed"

  @api
  Scenario: Proof is bound to the exact change
    Given the auth helper produced a valid recover payload with authProofNew A
    When I POST it with authProofNew replaced by B (or kdf.salt, passwordWrap.ct, expectedRev or email changed)
    Then the response is 401 with error "Recovery failed"

  @api
  Scenario: Replaying a successful recovery is refused
    Given I POSTed a valid recover payload and got 200 {ok: true, rev}
    When I POST the identical payload again within the challenge window
    Then the response is 409 with error "vault-conflict"

  @api
  Scenario: Failed proofs do not lock the owner out
    Given a unique client IP per request
    When I POST 10 forged proofs for "new@example.com"
    Then each response is 401
    And failedAttempts for "new@example.com" in .auth.json is unchanged
    And a normal login with the correct password succeeds

  @api
  Scenario: Recover rate limits
    Given a unique client IP
    When I make 11 requests within 60 seconds split across "POST /api/auth/recover/challenge" and "POST /api/auth/recover"
    Then the 11th response is 429 with error "Too many requests"
    # Both routes share one per-IP bucket (10/min). /recover also has a per-email bucket of 10 per 15 minutes,
    # counted before body validation: the 11th /recover for one email from fresh IPs is also 429.

  @api
  Scenario: Stale expectedRev
    Given the auth helper produced a valid recover payload
    And .vault.json's rev changed after the challenge (e.g. a device was added)
    When I POST the payload to "/api/auth/recover"
    Then the response is 409 with error "vault-conflict"
    And .auth.json is unchanged
