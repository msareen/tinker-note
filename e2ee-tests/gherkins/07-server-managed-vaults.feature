# Covers: lib/serverVault.ts, server/api/vault/server-key/route.ts, server/api/vault/unlock/route.ts,
#   server/api/auth/server-key/route.ts, server/api/auth/reset/route.ts, server/api/auth/register/route.ts (server copy check),
#   server/api/vault/route.ts (PUT verifyServerCopy, DELETE, tombstone errors), lib/vaultStore.ts (validateVaultInput,
#   updateVault, deleteVault, .vault-tombstone.json), lib/passwordResetTokens.ts, lib/passwordReset.ts,
#   scripts/reset-password.ts, scripts/server-key.ts, components/settings/ServerManagedSection.tsx,
#   components/settings/VaultSecurityModal.tsx, components/register/RegisterClient.tsx (protection choice),
#   components/reset/ResetClient.tsx + components/reset/ResetClient.tsx, store/vaultStore.ts (checkVault server-unlock path,
#   enableServerManaged, disableServerManaged), lib/crypto/vaultFile.ts (fetchServerKey, fetchServerUnlock),
#   lib/crypto/keyring.ts (finishRotation serverToKeep, prepareAdminReset), lib/vaultWriteGuard.ts,
#   lib/vaultChange.ts, hooks/useSyncLoop.ts + hooks/useEditor.ts (vault-change triggers), server/api/manifest/route.ts
#   (vault summary), server/api/search/route.ts, server/api/ai/transcribe-image/route.ts, lib/apiAuth.ts + lib/remoteMcp.ts
#   (remote-mcp keys), connected-lib/src/vault.ts (VaultSession server unlock), components/settings/ActivityModal.tsx
#
# Server-managed mode needs a server key. Start the throwaway server on port 3097 (never 3000) with:
#   SEED=$(bun run server-key generate)
#   env ORGANIZER_DIR=/tmp/e2ee-test-vault SERVER_VAULT_KEY=$SEED SERVER_VAULT_KEY_ID=sk1 \
#       NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=test-secret-test-secret-test-secret bun run dev --port 3097
# Scenarios tagged @no-server-key must be run against a server started WITHOUT SERVER_VAULT_KEY;
# scenarios tagged @key-rotation restart the server with a new seed / SERVER_VAULT_KEY_PREVIOUS="sk1:<old seed>".
# A "server-managed password account" is registered at /register with the "Server-managed" protection choice;
# a "server-managed separate-password account" is the separate-password test account (see 00-conventions.md)
# switched on in Settings -> Vault Security. "<rev>" / "<gen>" are read from GET /api/vault first.
# Do NOT PUT a placeholder vault into an account you still need to unlock: it replaces the real key material.
# Rate-limit buckets are in-memory and per IP/email: use a fresh "X-Forwarded-For: 10.x.y.z" per scenario.

Feature: Server-managed vaults (server holds a wrapped copy of the Vault Key)

  Background:
    Given a fresh vault dir
    And the server was started with SERVER_VAULT_KEY set

  # ---------- server key discovery ----------

  @api @smoke
  Scenario: A signed-in user can fetch their per-user server public key
    Given a signed-in account "a@example.com"
    When I GET "/api/vault/server-key"
    Then the response is 200 with "kid" equal to "sk1" and a base64url "pub" of 32 bytes

  @api
  Scenario: The server public key differs per account
    Given signed-in accounts "a@example.com" and "b@example.com"
    Then GET "/api/vault/server-key" returns a different "pub" for each, and the same "kid"

  @api
  Scenario: Server-key endpoint needs a session
    When I GET "/api/vault/server-key" with no session
    Then the response is 401

  @api @no-server-key
  Scenario: No server key configured
    Given a signed-in account
    When I GET "/api/vault/server-key"
    Then the response is 404 with error "server-key-not-configured"

  @api
  Scenario: Pre-registration server key is the same shape for registered and unregistered emails
    When I POST "/api/auth/server-key" {"email":"nobody@example.com"} with no session
    Then the response is 200 with "kid" "sk1" and a "pub"
    And POST "/api/auth/server-key" for an existing account's email returns the same "pub" that GET "/api/vault/server-key" gave that account

  @api
  Scenario: Pre-registration server key lowercases and trims the email
    When I POST "/api/auth/server-key" {"email":"  A@Example.COM "}
    Then "pub" equals the "pub" for "a@example.com"

  @api
  Scenario Outline: Pre-registration server key rejects a missing email
    When I POST "/api/auth/server-key" <body>
    Then the response is 400 with error "email required"

    Examples:
      | body             |
      | {}               |
      | {"email":""}     |
      | {"email":"   "}  |
      | {"email":42}     |

  @api
  Scenario: Pre-registration server key is rate limited per IP
    Given a unique client IP
    When I POST "/api/auth/server-key" 31 times within a minute with a valid email
    Then the 31st response is 429 with error "Too many requests"

  @api @no-server-key
  Scenario: Pre-registration server key with no server key configured
    When I POST "/api/auth/server-key" {"email":"a@example.com"}
    Then the response is 404 with error "server-key-not-configured"

  # ---------- registering a server-managed account ----------

  @ui @smoke @login-password
  Scenario: Registration offers a protection choice when the server has a key
    When I open "/register"
    Then I see a fieldset "How your notes are protected"
    And a radio "End-to-end encrypted (recommended)" is checked
    And a radio "Server-managed" is present with the text "Whoever runs the server can read your notes."

  @ui @login-password @no-server-key
  Scenario: Registration hides the protection choice without a server key
    When I open "/register"
    Then there is no "How your notes are protected" fieldset

  @ui @login-password
  Scenario: Registering as server-managed
    When I register "sm@example.com" choosing "Server-managed" with password "correct horse battery staple"
    Then I reach the recovery-key reveal
    And the reveal says "can also reset it for a server-managed vault"
    And "<vault>/.vault.json" has "access" "server-managed", "kekSource" "login-password", "enrollment.state" "done" and a "wraps.server" with "kind" "server" and "keyId" "sk1"

  @ui @login-password
  Scenario: Registering as end-to-end keeps the no-server-copy shape
    When I register "e2e@example.com" choosing "End-to-end encrypted (recommended)"
    Then "<vault>/.vault.json" has no "wraps.server" and "access" is absent or "zero-knowledge"
    And the reveal does not mention "server-managed vault"

  @api @login-password
  Scenario: Registration refuses a server copy made for a different email
    Given the auth helper builds a register body for "victim@example.com" with a server copy wrapped to the server key of "other@example.com"
    When I POST "/api/auth/register"
    Then the response is 400 with error "invalid server copy: server-copy-wrong-user"
    And no account "victim@example.com" exists in "ORGANIZER_DIR/.users.json"

  @api @login-password
  Scenario: Registration refuses a server copy that does not decrypt the vault identity
    Given the auth helper builds a register body whose "wraps.server" wraps a random key instead of the Vault Key
    When I POST "/api/auth/register"
    Then the response is 400 with error "invalid server copy: server-copy-invalid"

  @api @login-password
  Scenario: Registration refuses a server copy naming an unknown server key id
    Given the auth helper builds a register body whose "wraps.server.keyId" is "zz9"
    When I POST "/api/auth/register"
    Then the response is 400 with error "invalid server copy: server-copy-unknown-key"

  @api
  Scenario Outline: Vault structure rules for server-managed mode
    Given a signed-in password account at rev <rev>
    When I PUT "/api/vault" with a valid vault modified as "<change>" and expectedRev <rev>
    Then the response is 400 with error "<error>"

    Examples:
      | change                                              | error                                                           |
      | access "server-managed" with no wraps.server        | access "server-managed" and wraps.server must be set together   |
      | wraps.server present with access "zero-knowledge"   | access "server-managed" and wraps.server must be set together   |
      | access "root"                                       | access must be "zero-knowledge" or "server-managed"             |
      | wraps.server.kind "browser"                         | invalid wraps.server                                            |
      | wraps.server without keyId                          | invalid wraps.server                                            |
      | serverAccessRevokedAtGen 1.5                        | serverAccessRevokedAtGen must be an integer                     |

  # ---------- switching an existing vault on and off ----------

  @ui @smoke
  Scenario: Settings shows the switch on an end-to-end vault
    Given an unlocked, fully-enrolled separate-password account
    When I open Settings -> Vault Security
    Then I see the heading "Who can unlock this vault"
    And I see "End-to-end — only your devices can unlock it"
    And I see the button "Let the server unlock my vault…"

  @ui @no-server-key
  Scenario: Switch is unavailable without a server key
    Given an unlocked, fully-enrolled separate-password account
    When I open Settings -> Vault Security
    Then I see "Server-managed mode isn’t available on this server (no server key is configured)."
    And there is no "Let the server unlock my vault…" button

  @ui @smoke
  Scenario: Turning server-managed on
    Given an unlocked, fully-enrolled separate-password account with 3 notes
    When I click "Let the server unlock my vault…"
    Then I see "Your notes stay encrypted, but this is no longer end-to-end: whoever runs or breaks into the server can read them."
    And the "Make server-managed" button is disabled
    When I tick "I understand the server will be able to read my notes."
    And I type the Vault Password into "Confirm your Vault Password"
    And I click "Make server-managed"
    Then I see "Server-managed — encrypted, the server can unlock it"
    And "<vault>/.vault.json" has "access" "server-managed" and "wraps.server.label" "Server"
    And "rev" increased by 1 and "gen" is unchanged
    And all 3 notes on disk are byte-identical to before (nothing re-encrypted)

  @ui
  Scenario: Turning on with the wrong password
    Given an unlocked, fully-enrolled separate-password account
    When I tick the understanding box and enter a wrong password and click "Make server-managed"
    Then I see "Incorrect Vault Password"
    And ".vault.json" has no "wraps.server"

  @ui @login-password
  Scenario: Wrong password wording for a password account
    Given an unlocked server-managed-capable password account (end-to-end)
    When I try to enable server-managed with a wrong password
    Then the error reads "Incorrect password"
    And the input placeholder was "Confirm your password"

  @ui
  Scenario: Cancel leaves the vault untouched
    Given the confirm-on form is open with a password typed
    When I click "Cancel"
    Then the form closes, the password field is cleared and ".vault.json" is unchanged

  @ui @two-clients
  Scenario: Turning on survives another device changing the vault meanwhile
    Given browser A and browser B unlocked on the same vault
    And browser B trusts a new device (bumping rev) just before browser A clicks "Make server-managed"
    Then browser A still succeeds (the update is re-applied on the fresh vault) and ".vault.json" has both the new device wrap and "wraps.server"

  @api
  Scenario: Server refuses a server copy made for another user
    Given "a@example.com" is signed in with a vault at rev <rev>
    When I PUT "/api/vault" with "access":"server-managed" and "wraps.server" copied from "b@example.com"'s server-managed vault
    Then the response is 400 with error "invalid server copy: server-copy-wrong-user"
    And ".vault.json" is unchanged

  @api
  Scenario: Server refuses a copy under an unknown key id or that opens nothing
    When I PUT a server-managed vault whose "wraps.server.keyId" is "zz9"
    Then the response is 400 with error "invalid server copy: server-copy-unknown-key"
    When I PUT a server-managed vault whose server copy wraps a random 32-byte key
    Then the response is 400 with error "invalid server copy: server-copy-invalid"

  @api @no-server-key
  Scenario: Server refuses server-managed with no key configured
    When I PUT a vault with "access":"server-managed" and a "wraps.server"
    Then the response is 400 with error "server-key-not-configured"

  @api
  Scenario: An unchanged server copy is not re-verified
    Given a server-managed vault and the server restarted without SERVER_VAULT_KEY
    When I PUT the same vault with a new device wrap added and the identical "wraps.server" and "identity"
    Then the response is 200 (trusting a device keeps working while the server key is missing)

  @api
  Scenario: Mode changes are written to the activity log
    Given a vault switched from end-to-end to server-managed
    When I GET "/api/audit"
    Then an entry with action "vault-access-change" and path "server-managed" exists
    And Settings -> "Recent changes" labels it "Vault protection changed"

  @ui @smoke
  Scenario: Switching back to end-to-end
    Given an unlocked server-managed separate-password account at gen 1
    When I click "Switch back to end-to-end…"
    Then I see "The server’s copy of your key is removed straight away, and remote MCP stops working."
    When I click "Switch back"
    Then "<vault>/.vault.json" has "access" "zero-knowledge", no "wraps.server" and "serverAccessRevokedAtGen" 1
    And Vault Security shows "Action needed: the server held your current key, so rotate it below to finish switching back to end-to-end."

  @ui
  Scenario: Cancel while confirming the switch back
    Given the "Switch back" confirmation is open
    When I click "Cancel"
    Then ".vault.json" still has "access" "server-managed"

  @ui
  Scenario: Rotation clears the Action needed banner
    Given a vault just switched back with "serverAccessRevokedAtGen" 1 and "gen" 1
    When I run "Rotate Vault Key" with the Vault Password
    Then ".vault.json" "gen" is 2
    And the "Action needed: the server held your current key" banner is gone
    And "serverAccessRevokedAtGen" stays recorded as 1 but 2 > 1 so no banner shows

  @ui
  Scenario: Turning server-managed on again clears the revoked marker
    Given a vault with "serverAccessRevokedAtGen" 1 and "gen" 1 (action still owed)
    When I make it server-managed again with the Vault Password
    Then ".vault.json" has no "serverAccessRevokedAtGen" and the banner is gone

  @ui
  Scenario: Rotating a server-managed vault keeps the server copy usable
    Given an unlocked server-managed vault at gen 1
    When I run "Rotate Vault Key" with the Vault Password
    Then ".vault.json" "gen" is 2, "access" is still "server-managed" and "wraps.server" is present with "keyId" "sk1"
    And POST "/api/vault/unlock" returns "gen" 2 and a "vk" that decrypts the vault identity

  @manual
  Scenario: Switching back then reopening without a rotation leaves the server holding the old key
    Given a vault switched back to end-to-end and not rotated
    Then notes stay encrypted under the key the server already saw
    # manual: the "Action needed" banner is the only enforcement; nothing blocks normal use until rotation

  # ---------- server unlock endpoint ----------

  @api @smoke
  Scenario: Server unlock returns the Vault Key and gen
    Given a server-managed vault at gen 1
    When I POST "/api/vault/unlock"
    Then the response is 200 with a base64url "vk" of 32 bytes and "gen" 1
    And the response header "Cache-Control" is "no-store"

  @api
  Scenario: Server unlock is written to the activity log
    Given I POSTed "/api/vault/unlock" twice within 5 minutes
    When I GET "/api/audit"
    Then there is one coalesced "vault-unlock" entry for ".vault.json" with count 2
    And Settings -> "Recent changes" labels it "Server unlocked vault"

  @api
  Scenario: Server unlock refuses a zero-knowledge vault
    Given an end-to-end vault
    When I POST "/api/vault/unlock"
    Then the response is 403 with error "not-server-managed"

  @api
  Scenario: Server unlock with no vault
    Given an account with no ".vault.json"
    When I POST "/api/vault/unlock"
    Then the response is 404 with error "No vault"

  @api
  Scenario: Server unlock needs authentication
    When I POST "/api/vault/unlock" with no session
    Then the response is 401

  @api @no-server-key
  Scenario: Server unlock when the server lost its key
    Given a server-managed vault and the server restarted without SERVER_VAULT_KEY
    When I POST "/api/vault/unlock"
    Then the response is 503 with error "server-key-not-configured"

  @api @key-rotation
  Scenario: Server unlock when the copy names a key the server no longer has
    Given a server-managed vault made under "sk1" and the server restarted with only SERVER_VAULT_KEY_ID "sk2" and a new seed
    When I POST "/api/vault/unlock"
    Then the response is 403 with error "server-copy-unknown-key"

  @api
  Scenario: Server unlock refuses a copy moved in from another user's vault
    Given a server-managed vault whose "wraps.server" was replaced on disk with another user's
    When I POST "/api/vault/unlock"
    Then the response is 403 with error "server-copy-wrong-user"

  @api
  Scenario: Server unlock refuses a corrupted copy
    Given a server-managed vault whose "wraps.server.ct" was altered on disk
    When I POST "/api/vault/unlock"
    Then the response is 403 with error "server-copy-invalid"

  @api
  Scenario: Server unlock is rate limited per user
    Given a server-managed vault and a unique client IP
    When I POST "/api/vault/unlock" 121 times within a minute
    Then the 121st response is 429 with error "Too many requests"

  @api
  Scenario: A vault change invalidates the in-memory unlock cache
    Given a server-managed vault that was just unlocked once (cached)
    When I replace the vault with a different server-managed one (new key, same rev bumped via PUT)
    Then the next POST "/api/vault/unlock" returns the new vault's key, not the cached one

  @ui @smoke
  Scenario: Unlocking on a fresh browser needs no password
    Given a server-managed vault and a browser with no device identity
    When I open "/editor"
    Then I briefly see "Checking vault…" and then the editor with no "Unlock your vault" prompt
    And notes open and decrypt

  @ui
  Scenario: Server unlock failure falls back to the password gate
    Given a server-managed vault and "POST /api/vault/unlock" is routed to respond 503
    When I open "/editor"
    Then I see "Unlock your vault"
    And unlocking with the Vault Password works

  @ui
  Scenario: Reload keeps an end-to-end vault locked (no server unlock attempted)
    Given an end-to-end vault and a browser with no device identity
    When I reload "/editor"
    Then I see "Unlock your vault" and no request to "/api/vault/unlock" was made

  @cli
  Scenario: CLI with a key that has no X25519 part reads a server-managed vault
    Given a v1 API key without an X25519 part for a server-managed vault
    When I run "tinkernote cat note.md"
    Then the plaintext is printed (the session unlocks via POST "/api/vault/unlock")

  @cli
  Scenario: CLI with an old key cannot read an end-to-end vault
    Given an API key created before the vault was encrypted, against an end-to-end vault
    When I run "tinkernote cat note.md"
    Then the command exits 1 and the error explains the key cannot open the vault

  # ---------- server key rotation ----------

  @manual @key-rotation
  Scenario: server-key status shows which key each vault uses
    Given one server-managed vault under "sk1", one end-to-end vault and one account with no vault
    When I run "bun run server-key status" with ORGANIZER_DIR set and SERVER_VAULT_KEY_ID "sk1"
    Then it prints "Current server key id: sk1", "  sk1: 1  (current)" and "End-to-end vaults: 1   No vault: 1"

  @manual @key-rotation
  Scenario: server-key status marks previous and unknown keys
    Given SERVER_VAULT_KEY_ID "sk2" with SERVER_VAULT_KEY_PREVIOUS "sk1:<old seed>" and vaults under "sk1" and "zz9"
    When I run "bun run server-key status"
    Then it prints "Previous server key id: sk1", "previous — moves on next unlock" for sk1 and "UNKNOWN — this server cannot open these" for zz9

  @manual
  Scenario: server-key generate and usage errors
    When I run "bun run server-key generate"
    Then it prints a base64url string of 43 characters and exits 0
    When I run "bun run server-key bogus"
    Then it prints "Usage: bun run server-key <generate|status>" and exits 2
    When I run "bun run server-key status" without ORGANIZER_DIR
    Then it prints "ORGANIZER_DIR is not set" and exits 2

  @api @key-rotation
  Scenario: A copy under the previous key still opens and is re-made under the current key
    Given a server-managed vault whose "wraps.server.keyId" is "sk1"
    And the server restarted with SERVER_VAULT_KEY_ID "sk2", a new SERVER_VAULT_KEY and SERVER_VAULT_KEY_PREVIOUS "sk1:<old seed>"
    When I POST "/api/vault/unlock"
    Then the response is 200 and "vk" is the same as before the rotation
    And ".vault.json" now has "wraps.server.keyId" "sk2", a new "wraps.server.pub" and "rev" increased by 1
    And a second POST "/api/vault/unlock" returns the same "vk"

  @api @key-rotation
  Scenario: After the server key moves on, the old seed can be removed
    Given the previous scenario completed
    When the server restarts with only the "sk2" seed
    Then POST "/api/vault/unlock" is still 200

  @api @key-rotation
  Scenario: A rewrap that loses a race with another vault change is dropped quietly
    Given a vault under the previous key and a concurrent PUT that bumps rev just before the unlock's rewrap
    When I POST "/api/vault/unlock"
    Then the response is still 200 with the "vk" (VaultConflictError is swallowed)
    And a later unlock performs the rewrap

  @api @key-rotation
  Scenario: Malformed seeds are rejected
    When the server starts with SERVER_VAULT_KEY of 16 bytes
    Then server-key operations fail with "SERVER_VAULT_KEY must be 32 bytes, base64url-encoded"

  # ---------- search and AI decrypt server-side ----------

  @api @smoke
  Scenario: Server search decrypts a server-managed vault
    Given a server-managed vault with a note "n.md" whose plaintext contains "pelican" (on disk it is an envelope)
    When I GET "/api/search?q=pelican"
    Then the response is 200 and results include "n.md" with a matching plaintext line
    And "n.md" on disk is still an envelope

  @api
  Scenario: Server search still refuses an end-to-end vault
    Given an end-to-end vault
    When I GET "/api/search?q=pelican"
    Then the response is 409 with error "vault-encrypted"

  @api @no-server-key
  Scenario: Server search refuses a server-managed vault when the server lost its key
    Given a server-managed vault and the server restarted without SERVER_VAULT_KEY
    When I GET "/api/search?q=pelican"
    Then the response is 409 with error "vault-encrypted"

  @api
  Scenario: Server search skips a note it cannot decrypt
    Given a server-managed vault with one corrupted envelope and one good note containing "pelican"
    When I GET "/api/search?q=pelican"
    Then the response is 200 listing only the good note

  @api
  Scenario: Server search with a blank query on a server-managed vault
    When I GET "/api/search?q="
    Then the response is 200 with an empty "results" array

  @api
  Scenario: Image transcription decrypts a server-managed attachment
    Given a server-managed vault with an encrypted image attachment and GEMINI configured
    When I POST "/api/ai/transcribe-image" {"filename":"<media file>"}
    Then the response is 200 with "text" (the server decrypted the bytes in memory)

  @api
  Scenario: Image transcription refuses an end-to-end encrypted attachment
    Given an end-to-end vault with an encrypted image attachment
    When I POST "/api/ai/transcribe-image" {"filename":"<media file>"}
    Then the response is 501 with error "Transcription is not available for end-to-end encrypted attachments"

  # ---------- admin password reset ----------

  @manual @login-password
  Scenario: Admin issues a reset link
    Given a server-managed password account "sm@example.com"
    When I run "bun run reset-password sm@example.com" with ORGANIZER_DIR, NEXTAUTH_URL and SERVER_VAULT_KEY set
    Then it prints "Reset link for sm@example.com (valid until <ISO time 24 h ahead>, works once):"
    And the link looks like "<NEXTAUTH_URL>/reset#email=sm%40example.com&token=<43 chars>"
    And "ORGANIZER_DIR/.password-resets.json" has an entry for "sm@example.com" holding a SHA-256 "tokenHash" (not the token) and "expiresAt"
    And ".auth.json" and ".vault.json" are unmodified

  @manual @login-password
  Scenario Outline: reset-password CLI refusals
    When I run "bun run reset-password <arg>" for <situation>
    Then it exits <code> printing "<message>"

    Examples:
      | arg                | situation                              | code | message                                                                    |
      |                    | no argument                            | 2    | Usage: bun run reset-password <email>                                      |
      | --help             | an argument starting with "-"          | 2    | Usage: bun run reset-password <email>                                      |
      | ghost@example.com  | no such account                        | 1    | No account for ghost@example.com.                                          |
      | plain@example.com  | an account with no vault               | 1    | plain@example.com has no vault. This reset is only for server-managed vaults. |
      | g@example.com      | a separate-password (Google-style) vault | 1  | g@example.com signs in with Google; there is no app password to reset.     |
      | e2e@example.com    | an end-to-end password account         | 1    | end-to-end encrypted. Only the user's recovery key can reset it            |

  @manual @login-password
  Scenario: reset-password without ORGANIZER_DIR or SERVER_VAULT_KEY
    When I run "bun run reset-password sm@example.com" without ORGANIZER_DIR
    Then it exits 2 printing "ORGANIZER_DIR is not set (put it in .env.local or the environment)."
    When I run it without SERVER_VAULT_KEY
    Then it exits 1 printing "SERVER_VAULT_KEY is not set in this environment; the server could not open the vault for the reset."

  @manual @login-password
  Scenario: Running reset-password again replaces the link
    Given an issued link A for "sm@example.com"
    When I run "bun run reset-password sm@example.com" again giving link B
    Then link A's begin step returns 401 and link B's works

  @ui @smoke @login-password
  Scenario: User completes an admin reset
    Given a server-managed password account with 3 notes and an issued reset link
    When I open the link
    Then I see "Choose a new password" and "For sm@example.com."
    And the address bar no longer contains "token" (the fragment was removed)
    When I enter "a brand new passphrase" in "New password" and "Confirm password" and click "Change password"
    Then I see "Password changed" and "Sign in" to the app
    When I sign in at "/login" with the new password
    Then the 3 notes open with no unlock prompt for the old password
    And signing in with the old password gives "Incorrect email or password."
    And "<vault>/.audit.json" has a "password-reset" entry for ".auth.json"

  @ui @login-password
  Scenario: Reset page validates the new password client-side
    Given I opened a valid reset link
    When I type "short" in "New password"
    Then I see "At least 12 characters." and "Change password" is disabled
    When I type a valid password and a different "Confirm password"
    Then I see "Passwords don't match." and "Change password" is disabled

  @ui @login-password
  Scenario: Reset page without a token
    When I open "/reset" with no fragment
    Then I see "This link is incomplete. Open the full link the server admin sent you."
    And "Change password" is disabled

  @api @login-password
  Scenario: An invalid token gets the generic 401
    When I POST "/api/auth/reset" {"step":"begin","email":"sm@example.com","token":"wrong"}
    Then the response is 401 with error "This reset link is invalid or has expired. Ask the server admin for a new one."

  @api @login-password
  Scenario Outline: Ineligible or unknown accounts get the same 401 as a bad token
    Given a valid-looking token for <account>
    When I POST "/api/auth/reset" {"step":"begin","email":"<email>","token":"<token>"}
    Then the response is 401 with the same generic error and body

    Examples:
      | account                          | email             | token    |
      | an unknown email                 | ghost@example.com | anything |
      | an end-to-end password account   | e2e@example.com   | anything |
      | a separate-password account      | g@example.com     | anything |

  @api @login-password
  Scenario: An expired token is refused
    Given a reset token whose "expiresAt" in ".password-resets.json" was edited to the past
    When I POST "/api/auth/reset" with step "begin"
    Then the response is 401 with the generic error

  @api @login-password
  Scenario: A used token cannot be reused
    Given a valid token and a completed reset
    When I POST "/api/auth/reset" with step "begin" using the same token
    Then the response is 401 with the generic error
    And "ORGANIZER_DIR/.password-resets.json" no longer has the email

  @api @login-password
  Scenario: Begin does not consume the token
    When I POST "/api/auth/reset" with step "begin" twice with a valid token
    Then both responses are 200 with "vk", "gen" and "rev", header "Cache-Control" "no-store"
    And the token still works for step "finish"

  @api @login-password
  Scenario: Finish with a stale rev leaves the link working
    Given a begin response with "rev" <rev> and another device then changed the vault (rev bumped)
    When I POST "/api/auth/reset" with step "finish" and "expectedRev" <rev>
    Then the response is 409 with error "vault-conflict"
    And the token is still valid and ".auth.json" is unchanged

  @api @login-password
  Scenario Outline: Finish validates its payload
    When I POST "/api/auth/reset" with step "finish" and a valid token but <defect>
    Then the response is 400 with error "Malformed request"

    Examples:
      | defect                                               |
      | no "authProofNew"                                    |
      | "expectedRev" a string                               |
      | "kdf.m" different from the default Argon2 memory cost |
      | "kdf.t" different from the default                   |
      | "kdf.p" different from the default                   |
      | "passwordWrap.alg" not "AES-KW"                      |
      | no "passwordWrap"                                    |

  @api @login-password
  Scenario Outline: Reset request body validation
    When I POST "/api/auth/reset" with <body>
    Then the response is <status> with error "<error>"

    Examples:
      | body                                              | status | error                            |
      | {"step":"begin","email":"a@x.com"}                | 400    | Malformed request                |
      | {"step":"begin","token":"t"}                      | 400    | Malformed request                |
      | a valid email/token and step "sideways"           | 400    | step must be "begin" or "finish" |

  @api @login-password
  Scenario: Reset is rate limited per IP and per email
    Given a unique client IP
    When I POST "/api/auth/reset" 21 times within a minute
    Then the 21st response is 429 with error "Too many requests"
    Given another unique client IP
    When I POST "/api/auth/reset" 11 times for the same email within 15 minutes
    Then the 11th response is 429 with error "Too many requests"

  @api @login-password
  Scenario: Two simultaneous finishes cannot both succeed
    Given a valid token and two valid finish bodies sent at the same moment
    Then exactly one response is 200 {"ok":true} and the other is 401 with the generic error

  @api @login-password
  Scenario: Reset needs no session
    When I POST "/api/auth/reset" step "begin" with a valid token and no cookie
    Then the response is 200 (the token is the authority)

  @api @login-password
  Scenario: Reset with the server key gone
    Given a valid token and the server restarted without SERVER_VAULT_KEY
    When I POST "/api/auth/reset" with step "begin"
    Then the response is 401 with the generic error (ServerVaultError is not distinguishable)

  # ---------- write guard, tombstone, vault change ----------

  @api @smoke
  Scenario: Envelope with no vault is refused
    Given an account with no ".vault.json"
    When I POST "/api/files" {"path":"x.md","content":"---\ntnk: 1\nid: t\n---\nQUJD"}
    Then the response is 409 with error "no-vault" and a message starting "This account's encryption was turned off on another device."

  @api
  Scenario: Envelope below the vault's gen is stale
    Given a server-managed vault rotated to gen 2
    When I PUT "/api/files" an envelope whose header "gen" is 1
    Then the response is 409 with error "stale-vault" and "vaultGen" 2
    And the message begins "This was encrypted with a key that has since been replaced"

  @api
  Scenario: Envelope at gen + 1 is accepted during a rotation
    Given a vault at gen 2
    When I PUT "/api/files" an envelope whose header "gen" is 3
    Then the response is 200

  @api
  Scenario: Plaintext into a fully-enrolled vault
    Given a vault with "enrollment.state" "done"
    When I POST "/api/files" plain markdown
    Then the response is 409 with error "vault-encrypted"

  @api
  Scenario: Attachment write guards
    Given a vault at gen 2 with "enrollment.state" "done"
    When I upload an attachment with encryption metadata "gen" 1
    Then the response is 409 with error "stale-vault"
    When I upload a plaintext attachment
    Then the response is 409 with error "vault-encrypted"

  @api
  Scenario: Deleting a vault leaves a tombstone
    Given a vault at rev 7 and gen 3 that was disabled and deleted with DELETE "/api/vault?rev=7"
    Then "<vault>/.vault-tombstone.json" has "lastRev" 7, "lastGen" 3 and a "deletedAt"
    And GET "/api/vault" is 404 with "minGen" 4

  @api
  Scenario: A new vault must start above the tombstone
    Given a tombstone with "lastGen" 3
    When I PUT "/api/vault" with "create":true, "expectedRev":0 and a vault at gen 3
    Then the response is 409 with error "gen-too-low" and "minGen" 4
    When I PUT the same with gen 4
    Then the response is 200 and the new "rev" is greater than the tombstone's "lastRev"

  @api
  Scenario: Updating a missing vault never re-creates it
    Given an account with no vault
    When I PUT "/api/vault" without "create" and "expectedRev" 0
    Then the response is 409 with error "no-vault" and a message "There is no vault to update — it was removed on another device. Reload."
    And no ".vault.json" exists

  @api
  Scenario: Creating requires expectedRev 0
    When I PUT "/api/vault" with "create":true and "expectedRev" 5 on an account with no vault
    Then the response is 409 with error "no-vault"

  @api
  Scenario: Deleting a vault that is not being disabled
    Given an end-to-end vault with "enrollment.state" "done"
    When I DELETE "/api/vault?rev=<rev>"
    Then the response is 409 with error "not-disabling"

  @api
  Scenario: Deleting a vault that still holds ciphertext
    Given an end-to-end vault marked "running" with direction "decrypting" and one note still an envelope
    When I DELETE "/api/vault?rev=<rev>"
    Then the response is 409 with error "vault-not-empty" and a "scan" with "envelopeNotes" 1

  @api @login-password
  Scenario: A password account's vault cannot be deleted, even if server-managed
    Given a server-managed password account
    When I DELETE "/api/vault?rev=<rev>"
    Then the response is 400 with error "Encryption cannot be disabled for an email/password account — its login depends on the vault."

  @api
  Scenario: Deleting with a stale rev, or no rev
    When I DELETE "/api/vault?rev=<rev>-1"
    Then the response is 409 with error "vault-conflict"
    When I DELETE "/api/vault" without "rev"
    Then the response is 400 with error "rev must be a non-negative integer"

  @api
  Scenario: Deleting a server-managed separate-password vault clears the unlock cache
    Given a server-managed separate-password vault in "decrypting" state with no ciphertext left, unlocked once via POST "/api/vault/unlock"
    When I DELETE "/api/vault?rev=<rev>"
    Then the response is 200 {"ok":true}
    And POST "/api/vault/unlock" is now 404 with error "No vault"

  @api
  Scenario: Manifest carries the vault summary
    Given a server-managed vault at gen 2
    When I GET "/api/manifest"
    Then the response has "vault" {"gen":2,"access":"server-managed"}
    Given an end-to-end vault, "vault.access" is "zero-knowledge"
    Given no vault, "vault" is null

  @two-clients @ui @smoke
  Scenario: Another device rotating the key triggers the rescue-and-relock flow
    Given browser A and browser B unlocked on the same server-managed vault at gen 1
    And browser A has edited "n.md" offline-equivalent (route "/api/files" PUT aborts) so the note is dirty and unsynced
    When browser B runs "Rotate Vault Key" (gen becomes 2) and browser A's sync loop runs
    Then browser A shows the warning toast "Encryption settings changed on another device. Unlock again to continue — unsynced edits are kept."
    And browser A re-checks the vault and, being server-managed, unlocks again by itself at gen 2
    And browser A shows the info toast "1 unsynced note kept and will sync shortly."
    And after the next sync "n.md" on disk is an envelope with header "gen" 2 whose plaintext includes browser A's edit

  @two-clients @ui
  Scenario: Same rescue on an end-to-end vault needs the password
    Given browser A and browser B on an end-to-end vault, browser A with a dirty unsynced note
    When browser B rotates the key and browser A syncs
    Then browser A shows "Unlock your vault"
    And after unlocking, browser A shows "1 unsynced note kept and will sync shortly." and the edit reaches the server under gen 2

  @two-clients @ui
  Scenario: Pluralised rescue toast
    Given browser A has 2 dirty unsynced notes when the vault key changes elsewhere
    Then after re-unlocking the toast reads "2 unsynced notes kept and will sync shortly."

  @two-clients @ui
  Scenario: Save refused as stale triggers the same rescue
    Given browser A holds gen 1 while browser B rotated to gen 2 and browser A has not synced yet
    When browser A presses Ctrl+S on an edited note
    Then the server answers 409 "stale-vault" and browser A runs the rescue flow
    And the edit is not lost and is saved under gen 2 after re-unlock

  @two-clients @ui
  Scenario: Encryption turned off on another device
    Given browser A has a dirty unsynced note while browser B completes "Disable encryption"
    When browser A's sync loop sees "vault": null in the manifest
    Then the warning toast appears, the vault status becomes "no-vault"
    And browser A's note is stored as plaintext in IndexedDB and pushed as plaintext after "1 unsynced note kept and will sync shortly."

  @two-clients @ui
  Scenario: Switching access mode alone does not trigger a vault change
    Given browser A unlocked on an end-to-end vault
    When browser B turns server-managed on (same key, same gen)
    Then browser A's sync loop shows no "Encryption settings changed on another device." toast

  @two-clients @ui
  Scenario: Recreated vault under a new key
    Given browser A holds the old key of a deleted vault with dirty notes and browser B created a new vault (gen above the tombstone)
    When browser A saves
    Then the server answers "stale-vault" and browser A rescues, locks and asks for the new Vault Password

  @manual @two-clients
  Scenario: Closing the tab before re-unlocking
    Given the rescue flow ran and the tab was closed before the vault was unlocked again
    Then the unsynced edits stay in IndexedDB under the old key and are never pushed
    # manual: needs a human to close the tab mid-flow; plaintext is held in memory only by design

  # ---------- remote MCP (narrow exception for server-managed vaults) ----------

  @api
  Scenario: Remote MCP key is refused on a zero-knowledge vault
    Given an end-to-end vault with remote MCP switched on and a remote MCP key
    When I GET "/api/files" with that key and header "x-tinker-remote-mcp: 1"
    Then the response is 403 with error "remote-mcp-not-allowed" and a message starting "Remote MCP is not available for an end-to-end encrypted vault"

  @api
  Scenario: Remote MCP key works on a server-managed vault once enabled
    Given a server-managed vault, remoteMcpEnabled true and a remote MCP key
    When I GET "/api/files" with that key
    Then the response is 200
    When I POST "/api/vault/unlock" with that key
    Then the response is 200 with "vk"

  @api
  Scenario: Remote MCP key is refused while the setting is off
    Given a server-managed vault with remoteMcpEnabled false
    When I GET "/api/files" with a remote MCP key
    Then the response is 403 with message "Remote MCP is switched off for this account. Turn it on in Settings → Connect coding agents."

  @api
  Scenario: Remote MCP key is refused on routes outside the allowlist
    When I PUT "/api/vault" with a remote MCP key
    Then the response is 403 with error "remote-mcp-not-allowed"

  @api
  Scenario: An ordinary key sent through the remote MCP service is refused
    When I GET "/api/files" with an ordinary API key and header "x-tinker-remote-mcp: 1"
    Then the response is 403 with error "remote-mcp-not-allowed" and a message starting "Remote MCP only accepts a remote MCP key."

  @api
  Scenario: Switching back to end-to-end stops remote MCP
    Given a server-managed vault with a working remote MCP key
    When the owner clicks "Switch back"
    Then the same key gets 403 "remote-mcp-not-allowed" (reason zero-knowledge)

  # ---------- unbuilt / not applicable ----------

  @pending
  Scenario: Server-managed vault for a Google account with admin reset
    Given a Google-signed-in account switched to server-managed
    When the admin runs "bun run reset-password" for it
    Then a reset link is issued
    # pending: reset-password refuses a non-login-password vault ("signs in with Google; there is no app password to reset.")

  @pending
  Scenario: Server-managed mode survives deleting the server key with a graceful banner
    Given a server-managed vault and the server restarted without SERVER_VAULT_KEY
    When I open Settings -> Vault Security
    Then I see a warning that the server can no longer unlock this vault
    # pending: no such banner; ServerManagedSection only reports "Server-managed — encrypted, the server can unlock it" and the unlock gate silently falls back to the password prompt

  @pending
  Scenario: Server-key rotation can be driven from the app
    Given a server-managed vault under a previous server key
    Then an admin UI offers to re-wrap all vaults to the new key
    # pending: only the lazy per-vault rewrap on POST "/api/vault/unlock" exists; "bun run server-key status" is read-only
