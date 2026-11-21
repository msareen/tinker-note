# Covers: app/api/vault/route.ts (GET/PUT), lib/vaultStore.ts#validateVaultInput, app/api/files/route.ts
#   (rejectedVaultWrite, frontmatter injection), lib/fileSystem.ts#resolveSafePath, lib/vaultScan.ts,
#   app/api/vault/scan/route.ts, proxy.ts, lib/apiAuth.ts, lib/crypto/keyring.ts (non-extractable VK),
#   lib/db.ts, components/vault/UnlockGate.tsx
#
# Requests are made with playwright's request context carrying the signed-in session cookie unless a
# step says "no session". "<rev>" is read from GET /api/vault first. Do NOT PUT a placeholder vault
# into an account you still need to unlock: it replaces the real key material.

Feature: Server guardrails and security properties of the encrypted vault

  Background:
    Given a fresh vault dir
    And an unlocked, fully-enrolled vault with 5 notes

  # ---------- server guardrails ----------

  @api @smoke
  Scenario: Version advertises e2ee
    When I GET "/api/version"
    Then the response is 200 and "features" contains "e2ee-v1"

  @api
  Scenario: No vault yet
    Given the account has no ".vault.json"
    Then GET "/api/vault" is 404 "No vault has been created for this account"

  @api
  Scenario Outline: Invalid vault bodies are rejected
    When I PUT "/api/vault" with <body>
    Then the response is 400 with error "<error>"

    Examples:
      | body                                      | error                                                       |
      | {"expectedRev":-1,"vault":<valid>}        | expectedRev must be a non-negative integer                  |
      | {"expectedRev":<rev>} (no vault)          | body must be an object                                      |
      | a valid vault with "version": 2           | version must be 1                                           |
      | a valid vault with "kekSource": "other"   | kekSource must be "separate-password" or "login-password"   |
      | a valid vault without wraps.password      | invalid wraps.password                                      |
      | enrollment.direction "sideways"           | invalid enrollment.direction                                |

  @api
  Scenario: Compare-and-swap on rev
    Given the vault is at rev <rev>
    When I PUT "/api/vault" with the current record and expectedRev <rev>-1
    Then the response is 409 "vault-conflict" with "current".rev equal to <rev>
    And ".vault.json" on disk is unchanged

  @api
  Scenario: Envelope with no vault
    Given an account with no ".vault.json"
    When I POST "/api/files" {"path":"x.md","content":"---\ntnk: 1\nid: t\n---\nQUJD"}
    Then the response is 409 "no-vault" with a "message" starting "This account's encryption was turned off on another device."
    And "x.md" does not exist on disk

  @api
  Scenario: Envelopes are stored verbatim, plaintext gets frontmatter
    Given a vault in state "running"
    When I POST an envelope to "env.md" and plaintext "hello" to "plain.md"
    Then "env.md" on disk is byte-identical to what was sent
    And "plain.md" on disk starts with "---\ndate: '" and contains "source: web" then "hello"

  @api
  Scenario: Scan counts by header only
    When I GET "/api/vault/scan"
    Then the response has numeric plaintextNotes, envelopeNotes, plaintextRecycle, envelopeRecycle, plaintextMedia, encryptedMedia
    And envelopeNotes is 5 and plaintextNotes is 0
    And files under ".published/" and ".shared/" are not counted

  @api
  Scenario: Unauthenticated access
    Given there is no session and no Authorization header
    Then GET "/api/vault", GET "/api/vault/scan", GET "/api/files" and GET "/api/manifest" return 401 {"error":"Unauthorized"}
    And GET "/editor" redirects to "/login"

  @api
  Scenario: Path traversal is refused
    When I POST "/api/files" with path "../../etc/x.md"
    Then the response is not 2xx (currently 500 with "Path traversal detected", not a 4xx)
    And nothing is written outside ORGANIZER_DIR/<user dir>

  @api
  Scenario: The server stores no key material
    When I search every file under ORGANIZER_DIR for the Vault Password, the recovery key (with and without dashes) and every note's plaintext
    Then there are no matches outside ".published/" and ".shared/"

  @api
  Scenario: Concurrent saves never produce a mixed file
    # May fail today: lib/fileSystem.ts#writeFile uses fs.writeFile in place, not temp-file + rename.
    When two clients PUT different envelopes of different lengths to one path simultaneously, 20 times
    Then each time the file on disk is exactly one of the two envelopes

  # ---------- client security properties ----------

  @ui
  Scenario: No secrets in browser storage
    When I dump localStorage, sessionStorage and every store of IndexedDB "tinker-note-docs"
    Then none contains the Vault Password, the recovery key or any note's plaintext
    And the "vault" store's device key is a CryptoKey object, not raw bytes

  @ui
  Scenario: No secrets in network traffic
    When I record all request bodies and URLs during vault creation, unlock and a save
    Then none contains the Vault Password or the recovery key
    And every PUT /api/files body "content" is an envelope

  @ui @manual
  Scenario: The session Vault Key is non-extractable
    # The keyring is module-private; reach it with a devtools breakpoint. Also covered by keyring.test.ts.
    When I call crypto.subtle.exportKey("raw", <session VK>)
    Then it throws

  @ui
  Scenario: Console is clean of secrets
    When I capture console output during create, unlock, edit and save
    Then it contains no Vault Password, recovery key or note plaintext

  @ui
  Scenario: Back button does not reveal a locked note
    Given "a.md" is open
    When I reload the page (this re-locks the vault; there is no Lock button) and press Back
    Then the unlock gate is shown and no note text is visible

  @ui
  Scenario: Password fields carry autocomplete hints
    Then the unlock field "Vault Password" and "Confirm your Vault Password" have autocomplete "current-password"
    And the vault creation fields have autocomplete "new-password"
