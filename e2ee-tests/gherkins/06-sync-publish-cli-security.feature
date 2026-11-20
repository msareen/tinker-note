Feature: Offline sync, publishing, CLI, server guardrails and security properties

  Background:
    Given an unlocked, fully-enrolled vault with 5 notes cached

  # ---------- offline sync ----------

  @ui @smoke
  Scenario: IndexedDB holds ciphertext at rest
    When I read the "notes" store via devtools
    Then every "content" is an envelope

  @ui
  Scenario: Edit offline then sync
    Given the browser goes offline
    When I edit "a.md" and save, then come back online
    Then the server copy is an envelope with the new text and is not double-wrapped

  @ui
  Scenario: A dirty local copy wins over a newer server copy
    Given "a.md" is dirty locally and newer on the server
    When sync runs
    Then the local content wins

  @ui
  Scenario: Offline create is replayed
    Given offline, I create "new.md"
    When online returns
    Then "new.md" exists on the server as an envelope

  @ui
  Scenario: A locked vault never surfaces cached ciphertext
    Given I lock the vault
    Then opening a cached note shows nothing, not an envelope string

  @ui
  Scenario: Sync starts only after unlock
    Given a locked vault
    Then no request to "/api/manifest" or "/api/files" is made until unlock

  @ui @two-clients
  Scenario: Edits propagate between clients
    When A edits "a.md" and B syncs
    Then B shows A's text

  @ui
  Scenario: Remote deletion removes a clean local copy
    When the note is deleted on the server
    Then the next sync removes it from IndexedDB

  # ---------- publishing ----------

  @ui @smoke
  Scenario: Publish warns that the copy is not encrypted
    When I click Publish on "post.md"
    Then a confirm dialog says the copy is "NOT end-to-end encrypted"
    When I accept
    Then the blog URL renders the text for an anonymous visitor
    And "post.md" in the vault is still an envelope
    And ".published/post.md" is plaintext

  @ui
  Scenario: Declining publish does nothing
    When I decline the dialog
    Then nothing is published

  @ui
  Scenario: Unpublish removes the public copy
    When I unpublish
    Then the blog URL returns 404

  @ui
  Scenario: Edits re-declassify automatically
    Given "post.md" is published
    When I edit and save
    Then the public page shows the new text

  @ui
  Scenario: Share link
    When I share the note
    Then "/share/<token>" is readable without signing in
    And revoking it makes the link 404

  @api
  Scenario: Only published media is served publicly
    Then an unreferenced media file is not served by "/api/blog/media"

  # ---------- CLI ----------

  @cli
  Scenario: CLI sees ciphertext or a clear message
    When I run "tinkernote cat a.md"
    Then the output is an envelope or a clear "vault locked" message

  @cli
  Scenario: whoami reports versions
    When I run "tinkernote whoami"
    Then app and CLI versions are printed

  @cli
  Scenario: Plaintext CLI write is refused
    When I run "tinkernote write plain.md --content hi"
    Then the command fails mentioning encryption

  @cli
  Scenario: Server-side search is refused
    When I run "tinkernote search foo"
    Then it reports 409 vault-encrypted

  # ---------- server guardrails ----------

  @api @smoke
  Scenario: Version advertises e2ee
    When I GET "/api/version"
    Then "features" contains "e2ee-v1"

  @api
  Scenario: No vault yet
    Given a fresh vault dir
    Then GET "/api/vault" is 404

  @api
  Scenario Outline: Invalid vault bodies are rejected
    When I PUT "/api/vault" with <body>
    Then the response is 400

    Examples:
      | body                            |
      | an empty object                 |
      | version 2                       |
      | kekSource "other"               |
      | missing wraps.password          |
      | enrollment.direction "sideways" |
      | negative expectedRev            |

  @api
  Scenario: Compare-and-swap on rev
    Given a vault at rev 3
    When I PUT with expectedRev 2
    Then the response is 409 "vault-conflict" with the current record

  @api
  Scenario: Envelope with no vault
    Given an account with no vault
    When I POST an envelope to "/api/files"
    Then the response is 409 "no-vault"

  @api
  Scenario: Scan counts by header only
    When I GET "/api/vault/scan"
    Then counts reflect envelopes vs plaintext notes, recycle and media

  @api
  Scenario: Recycle content endpoints
    When I PUT "/api/recycle" with new content for an entry
    Then GET returns the new content, and name and mtime are preserved

  @api
  Scenario: Media replace
    When I PUT "/api/media" with new bytes and encryption metadata
    Then bytes and metadata change
    When I PUT with no metadata
    Then the attachment is plaintext

  @api
  Scenario: Unauthenticated access
    Given there is no session
    Then "/api/vault", "/api/vault/scan" and "/api/files" return 401

  @api
  Scenario: Path traversal
    When I POST "/api/files" with path "../../etc/x.md"
    Then the response is 4xx and nothing is written outside ORGANIZER_DIR

  @api
  Scenario: The server stores no key material
    When I search every file under the vault dir for the password, the recovery key and raw key bytes
    Then there are no matches

  @api
  Scenario: Concurrent saves never produce a mixed file
    When two clients PUT different envelopes to one path simultaneously
    Then the file is one valid envelope

  # ---------- client security properties ----------

  @ui
  Scenario: No secrets in browser storage
    When I dump localStorage, sessionStorage and IndexedDB
    Then none contain the password, recovery key or raw Vault Key bytes

  @ui
  Scenario: No secrets in network traffic
    When I record all requests during create, unlock and save
    Then none contain the password or recovery key

  @ui
  Scenario: The session key is non-extractable
    When I call exportKey on it
    Then it throws

  @ui
  Scenario: Console is clean of secrets
    Then logs contain no key bytes or note plaintext

  @ui
  Scenario: Back button does not reveal a locked note
    Given I lock the vault
    When I press Back
    Then no plaintext is shown

  @ui @manual
  Scenario: Password manager hints
    Then password fields use new-password / current-password autocomplete
