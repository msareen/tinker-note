# Covers: server/api/vault/route.ts (GET/PUT), lib/vaultStore.ts#validateVaultInput, server/api/files/route.ts
#   (rejectedVaultWrite → lib/vaultWriteGuard.ts, frontmatter injection), lib/fileSystem.ts#resolveSafePath,
#   lib/vaultScan.ts, server/api/vault/scan/route.ts, lib/vaultStore.ts (create flag, tombstone, atomic write),
#   lib/atomicWrite.ts, server/api/{media,media/upload,recycle,manifest}/route.ts (guards, vault summary),
#   server/gate.ts, lib/apiAuth.ts, lib/crypto/keyring.ts (non-extractable VK), lib/db.ts,
#   components/vault/UnlockGate.tsx
# (Server-managed access, /api/vault/unlock, remote-MCP key scope and /reset are covered in 07/08.)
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
    Given the account has no ".vault.json" and never had one
    Then GET "/api/vault" is 404 "No vault has been created for this account" with "minGen" 1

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
  Scenario: Creating a vault must be explicit
    Given the account has no ".vault.json"
    When I PUT "/api/vault" with a valid vault and expectedRev 0 but no "create"
    Then the response is 409 with error "no-vault"
    And ".vault.json" does not exist
    When I PUT it with "create": true
    Then the response is 200 with rev 1

  @api
  Scenario: A deleted vault leaves a tombstone that raises the floor
    Given a vault at gen 3 and rev 7 in state "running"/"decrypting" with no ciphertext left, and I DELETE it
    Then ".vault-tombstone.json" in the user dir has lastGen 3, lastRev 7 and a deletedAt
    And GET "/api/vault" is 404 with "minGen" 4
    When I PUT "/api/vault" with create true and a vault at gen 3
    Then the response is 409 "gen-too-low" with "minGen" 4
    When I PUT it with gen 4
    Then the response is 200 and the new vault's rev is 8 or higher
    And a later tombstone keeps the larger of the old and new counters (it never goes backwards)

  @api
  Scenario: An unreadable tombstone is ignored, not fatal
    Given ".vault-tombstone.json" contains "not json"
    Then GET "/api/vault" is 404 with "minGen" 1 and creating a vault with gen 1 succeeds

  @api
  Scenario Outline: The write guard refuses a note or attachment that nobody could read
    # lib/vaultWriteGuard.ts. Header/metadata checks only; nothing is decrypted.
    Given <vault state>
    When I <write>
    Then the response is 409 with error "<error>"
    And nothing was written

    Examples:
      | vault state                         | write                                                          | error           |
      | no vault                            | POST /api/files with an envelope                               | no-vault        |
      | no vault                            | PUT /api/recycle with an envelope for an existing entry        | no-vault        |
      | no vault                            | POST /api/media/upload with enc* fields                        | no-vault        |
      | vault at gen 2, state "done"        | POST /api/files with an envelope at gen 1                      | stale-vault     |
      | vault at gen 2, state "done"        | PUT /api/media with enc* fields and encGen 1                   | stale-vault     |
      | vault at gen 2, state "done"        | POST /api/files with plaintext                                 | vault-encrypted |
      | vault at gen 2, state "done"        | POST /api/media/upload without enc* fields                     | vault-encrypted |

  @api
  Scenario: Refusals carry a human message and the vault gen
    When the guard refuses with "stale-vault"
    Then the body has "message" containing "Reload and unlock again" and numeric "vaultGen"
    When the guard refuses with "no-vault"
    Then the message contains "encryption was turned off on another device"

  @api
  Scenario: The guard accepts what a legitimate client sends
    Given a vault at gen 2, state "done"
    Then POST /api/files with an envelope at gen 2 is 200
    And POST /api/files with an envelope at gen 3 (rotation in progress) is 200
    And POST /api/media/upload with enc* fields and encGen 2 is 200
    And PATCH /api/media with only { id, newName } is 200

  @api
  Scenario: The vault summary tracks what the guard enforces
    Given a vault at gen 2
    Then GET "/api/manifest" has "vault": { "gen": 2, "access": "zero-knowledge" }
    And after the vault is deleted it has "vault": null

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
    And PUT "/api/vault", PUT "/api/recycle", POST "/api/media/upload" and PUT "/api/media" also return 401
    And GET "/editor" redirects to "/login"

  @api
  Scenario: An invalid bearer token is 401, not a redirect
    When I GET "/api/vault" with header "Authorization: Bearer garbage" and no cookie
    Then the response is 401 {"error":"Invalid API key"}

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
  Scenario: Concurrent vault writes never leave a partial or stray file
    # .vault.json, .vault-tombstone.json, .users.json and .api-keys.json are written temp-file + rename
    # (lib/atomicWrite.ts, lib/vaultStore.ts). Note files are NOT — see the scenario below.
    When 20 clients PUT "/api/vault" at once with the same expectedRev
    Then every response is 200 or 409 "vault-conflict"
    And ".vault.json" parses as JSON and its rev is greater than the old rev
    And no "*.tmp" file remains in the user dir

  # lib/vaultStore.ts#updateVault reads the record, compares rev, then writes, with no in-process lock between
  # the read and the write (unlike withAuthStoreLock / apiKeyStore's withStoreLock), so two simultaneous PUTs
  # with the same expectedRev can both pass the check. Unconfirmed; run to see.
  @api @pending
  Scenario: Exactly one of several simultaneous vault PUTs wins
    When 20 clients PUT "/api/vault" at once with the same expectedRev
    Then exactly one gets 200 and 19 get 409 "vault-conflict"
    And ".vault.json" rev equals the old rev + 1

  @api
  Scenario: A reader never sees a truncated .users.json
    Given an approved user making authenticated requests in a loop
    When 10 registrations for other emails are performed at the same time
    Then every authenticated request during that time is 200 (never a 401/500 from a half-written .users.json)
    And ORGANIZER_DIR/.users.json parses as JSON afterwards
    # Concurrent registrations can still drop each other's entry (documented lost-update limit); only truncation is asserted.

  @api
  Scenario: Concurrent saves never produce a mixed file
    # May fail today: lib/fileSystem.ts#writeFile (note content) still uses fs.writeFile in place, not
    # temp-file + rename (only the JSON stores moved to lib/atomicWrite.ts).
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
