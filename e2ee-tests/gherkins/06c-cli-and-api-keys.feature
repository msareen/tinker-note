# Covers: cli/tinker-note-cli.ts (cmdCat, cmdWrite, cmdSearch, cmdSync, cmdWhoami, cmdLogout, cmdReorder, fail),
#   connected-lib/src/order.ts (reorderInFolder, reorderNames, findSiblings, formatReorder),
#   connected-lib/src/blog.ts (publishNote, unpublishNote, listPublished, republishIfPublished), cmdPublish,
#   cli/logout.ts, connected-lib/src/vault.ts (VaultSession: decryptIfNeeded, encryptIfNeeded, writeNote
#   retry, localSearch, vaultSummary, openVault errors), connected-lib/src/api.ts (describeApiError,
#   mintAssertion, planSync, applySync, uploadFile, downloadFile, .sync-track), connected-lib/src/crypto.ts,
#   cli/README.md, components/settings/ApiKeysModal.tsx, lib/apiKeyVaultLink.ts, server/api/keys/route.ts,
#   lib/apiKeyAuth.ts, lib/apiKeyStore.ts (atomic write, store lock, touch throttle), lib/apiAuth.ts,
#   lib/audit.ts (detectVia), server/api/search, server/api/version, server/gate.ts, lib/vaultWriteGuard.ts
# (cli/tinker-api.ts is now a one-line re-export; the browser login, install and MCP are in 08.)
#
# Invocation: `tinkernote <cmd>` means the built CLI, or `bun run cli <cmd>` from the repo root, with
#   env TINKER_TOKEN=<tnk_… token> set (it overrides ~/.tinker-cli/config.env — never touch the real one).
#   The token's server URL comes from NEXTAUTH_URL, so the server must run with
#   NEXTAUTH_URL=http://localhost:3097. Exit codes: 0 ok, 1 HTTP error ("<message> (<status>)" on
#   stderr), 2 usage/config error. The runner is not a TTY: prompts are refused, so pass --yes, --json or
#   --dry-run as each scenario says.
# Minting a key in the UI: Settings → "Manage API Keys" → modal "API Keys" → label input
#   "Label (e.g. my-laptop-cli)", for a vault also "Vault Password (to link this key to your vault)",
#   expiry <select> ("30 days" | "90 days" | "1 year" | "Never"), button "Generate key" → copy the
#   token from the <pre> below "Save this now — the key will not be shown again." → "Done".
# On disk: key records in ORGANIZER_DIR/.api-keys.json; key ids in .users.json "apiKeyIds";
#   a key's vault wrap in ".vault.json" wraps.devices[<keyId>] with "kind": "api-key".

@cli
Feature: CLI, API keys and bearer authentication against an encrypted vault (Phase 4)

  Background:
    Given a fresh vault dir
    And an unlocked, fully-enrolled vault with "a.md" containing "cli-phrase-a"
    And a key "test-cli" minted in the UI with the Vault Password, exported as TINKER_TOKEN

  # ---------- key issuance ----------

  @ui
  Scenario: Minting a key on an encrypted vault links it to the vault
    Then the modal shows "Your vault is encrypted. A new key will be able to decrypt your notes"
    And after "Generate key" the reveal text includes "a key that decrypts your notes. Treat it exactly like your Vault Password."
    And ".vault.json" wraps.devices has an entry keyed by the new key id with "kind": "api-key" and "label": "test-cli"
    And ".api-keys.json" holds only a PEM public key for it, never a private key

  @ui
  Scenario: The Vault Password is required to mint a key for a vault
    When I enter label "x" with an empty Vault Password and click "Generate key"
    Then I see "Vault Password is required to link this key to your vault"
    And no POST /api/keys was sent

  @ui
  Scenario: A wrong Vault Password leaves no orphan key
    When I enter label "x", a wrong Vault Password, and click "Generate key"
    Then I see "incorrect vault password"
    And the key POSTed a moment earlier was revoked again (DELETE /api/keys?id=<id>) and "x" is listed as "revoked"

  # ---------- reading and writing ----------

  @smoke
  Scenario: whoami reports both versions
    When I run "tinkernote whoami"
    Then stdout line 1 is "authenticated OK as <email> (key <keyId>) @ http://localhost:3097"
    And stdout line 2 matches /^cli \S+ · server \S+$/ with the server version equal to package.json "version"
    And stdout line 3 is "vault: end-to-end, decrypted on this machine"
    And "tinkernote whoami --json" has "vault": "end-to-end" and "unlock": "device" plus "cliVersion"

  Scenario: cat decrypts
    When I run "tinkernote cat a.md"
    Then stdout contains "cli-phrase-a" and does not contain "tnk:"
    And "tinkernote cat a.md --json" prints JSON whose "content" is the plaintext

  Scenario: write encrypts a new note
    When I run "tinkernote write cli.md --content 'cli-written'"
    Then stdout is "created cli.md"
    And "cli.md" on disk is an envelope
    And the browser opens "cli.md" showing "cli-written"

  Scenario: write over an existing note keeps its envelope id
    Given "a.md" on disk has envelope header "id: <id>"
    When I run "tinkernote write a.md --content 'changed'"
    Then stdout is "updated a.md"
    And "a.md" on disk is an envelope with the same "id: <id>"

  Scenario: write refuses empty stdin
    When I run "tinkernote write a.md < /dev/null"
    Then it exits 2 with "refusing to write empty content to a.md — stdin was empty."
    And "a.md" is unchanged

  Scenario: search falls back to local decrypted search
    When I run "tinkernote search cli-phrase"
    Then the server answered GET /api/search with 409 "vault-encrypted"
    And stdout lists "a.md" and a line "  <n>: cli-phrase-a"
    And "tinkernote search zzz-nothing" prints "no matches"

  Scenario: A key minted before the vault existed cannot decrypt
    Given a key "old-cli" minted while the account had no vault
    When I run "tinkernote cat a.md" with that token
    Then it exits 2 with "This API key predates vault-decryption support. Regenerate it in Settings → API Keys"
    And "tinkernote write z.md --content x" with that token also exits 2 and "z.md" is not created

  @api
  Scenario: A plaintext write from an outdated client is refused legibly
    When I POST /api/files {"path":"old.md","content":"plain"} with a valid bearer token
    Then the response is 409 "vault-encrypted"
    # The current CLI never sends this (it encrypts or errors first); describeApiError maps it to
    # "This vault is end-to-end encrypted and this client sent plaintext. …" for older flows.

  # ---------- reorder (sidebar manual order) ----------
  # Automated against a fake server in cli/reorder.test.ts; these run against the real one.

  Rule: reorder changes a note's place inside its folder

    Background:
      Given notes "r/alpha.md", "r/beta.md", "r/gamma.md", "r/delta.md" written with "tinkernote write"
      And "tinkernote ls r" lists them alpha, beta, delta, gamma (no saved order: alphabetical)

    Scenario: --top moves a note first and prints the new order
      When I run "tinkernote reorder r/delta.md --top"
      Then it exits 0 and stdout is:
        """
        moved r/delta.md to position 1 in r
        1. delta.md
        2. alpha.md
        3. beta.md
        4. gamma.md
        """
      And "ordering.r" in ".app-state.json" is ["delta.md","alpha.md","beta.md","gamma.md"]
      And "tinkernote ls r" lists delta, alpha, beta, gamma

    Scenario Outline: Every way to name a position
      Given the order of "r" is delta, alpha, beta, gamma
      When I run "tinkernote reorder <args>"
      Then it exits 0 and the order of "r" is <order>
      Examples:
        | args                                  | order                        |
        | r/delta.md --bottom                   | alpha, beta, gamma, delta    |
        | r/gamma.md --position 2               | delta, gamma, alpha, beta    |
        | r/alpha.md --position 99              | delta, beta, gamma, alpha    |
        | r/gamma.md --before r/alpha.md        | delta, gamma, alpha, beta    |
        | r/delta.md --after r/beta.md          | alpha, beta, delta, gamma    |
        | --top r/gamma.md                      | gamma, delta, alpha, beta    |

    Scenario: A folder is reordered like a note
      Given "tinkernote mkdir r/sub" was run
      When I run "tinkernote reorder r/sub --top"
      Then stdout starts with "moved r/sub to position 1 in r" and "1. sub"

    Scenario: A root item is saved under the root key
      When I run "tinkernote reorder r --bottom"
      Then stdout contains "in vault root"
      And "ordering.userRoot" in ".app-state.json" ends with "r"

    Scenario: --json prints the result object
      When I run "tinkernote reorder r/beta.md --top --json"
      Then stdout is JSON {"path":"r/beta.md","folder":"r","position":1,"order":["beta.md","alpha.md","delta.md","gamma.md"]}

    Scenario: The web sidebar shows the order the CLI saved
      Given I ran "tinkernote reorder r/gamma.md --top"
      When the browser, in Manual sort, clicks Refresh and expands "r"
      Then its rows are gamma, alpha, beta, delta

    Scenario Outline: Bad arguments are refused before any request
      When I run "tinkernote reorder <args>"
      Then it exits 2 with "<message>" on stderr
      And the server received no request
      Examples:
        | args                              | message                                           |
        |                                   | usage: reorder <path>                             |
        | r/alpha.md                        | give exactly one of --top, --bottom, --position   |
        | r/alpha.md --top --bottom         | give exactly one of --top, --bottom, --position   |
        | r/alpha.md --position 0           | --position must be a whole number, 1 or more      |
        | r/alpha.md --before               | --before requires a value                         |

    Scenario Outline: Impossible requests exit 1 and save nothing
      When I run "tinkernote reorder <args>"
      Then it exits 1 with "<message>" on stderr
      And ".app-state.json" is unchanged
      Examples:
        | args                                  | message                                              |
        | r/nope.md --top                       | No note or folder at "r/nope.md"                     |
        | r/alpha.md --before other/x.md        | is not in the same folder as the item (r)            |
        | r/alpha.md --after r/alpha.md         | An item cannot be placed before or after itself      |
        | r/alpha.md --after r/missing.md       | No note or folder at "r/missing.md"                  |

    Scenario: A --json error goes to stderr as JSON
      When I run "tinkernote reorder r/nope.md --top --json"
      Then it exits 1, stdout is empty and stderr is {"ok":false,"error":"No note or folder at \"r/nope.md\""}

    Scenario: Reordering works on an encrypted vault without decrypting anything
      When I run "tinkernote reorder r/beta.md --top"
      Then the only requests were GET /api/files and PUT /api/order
      And every note under "r" on disk is still an envelope

  # ---------- publish (blog) ----------
  # Parity with the MCP publish_note / unpublish_note / list_published (08). Automated against a fake
  # server in cli/publish.test.ts (plaintext vault) and connected-lib/blog.test.ts (encrypted).

  Rule: publish declassifies a note onto the public blog

    Background:
      Given "p/post.md" containing "---\ntitle: CLI post\n---\ncli-public-phrase" written with "tinkernote write"
      And the account's blog name is <blogName>

    Scenario: --yes publishes the decrypted note and prints its URL
      When I run "tinkernote publish p/post.md --yes"
      Then it exits 0 and stdout is "published p/post.md → <app>/blog/<blogName>/p/post"
      And a signed-out browser at that URL shows "CLI post" and "cli-public-phrase"
      And ".published/p/post.md" is plaintext, "p/post.md" on disk is still an envelope
      And ".blog.json" has an entry {"page_path":"p/post.md","title":"CLI post"}

    Scenario: --title overrides the frontmatter title
      When I run "tinkernote publish p/post.md --yes --title 'Other title'"
      Then the blog list shows "Other title"

    Scenario: Publishing again replaces the public copy and keeps the date
      Given "p/post.md" was published yesterday
      When I run "tinkernote publish p/post.md --yes"
      Then stdout starts with "updated the public copy of p/post.md"
      And its "published_date" in ".blog.json" is unchanged

    Scenario: Without a terminal, publish refuses unless --yes
      When I run "tinkernote publish p/post.md" with stdin closed
      Then it exits 2 with "NOT end-to-end encrypted" and "pass --yes" on stderr
      And nothing is published
      And "tinkernote publish p/post.md --json" also exits 2 with "Pass --yes to publish with --json"

    Scenario: In a terminal, publish asks first
      When I run "tinkernote publish p/post.md" in a terminal and answer "n"
      Then it exits 1 with "not published" and nothing is published
      When I run it again and answer "y"
      Then it exits 0 and prints the URL

    Scenario: write to a published note updates the public page
      Given "p/post.md" is published
      When I run "tinkernote write p/post.md --content 'changed-public-phrase'"
      Then stdout is "updated p/post.md" then "also updated its public copy → <app>/blog/<blogName>/p/post"
      And the public page shows "changed-public-phrase"

    Scenario: write to an unpublished note publishes nothing
      When I run "tinkernote write p/post.md --content 'private edit'"
      Then stdout is only "updated p/post.md" and ".blog.json" is unchanged

    Scenario: An encrypted vault's attachments are published as they are, with a warning
      Given "p/pic.md" embeds "![x](media://<id>.jpg)"
      When I run "tinkernote publish p/pic.md --yes"
      Then stdout contains "warning:" and "images and audio in this note will not display on the blog"

    Scenario: unpublish and published
      Given "p/post.md" is published
      When I run "tinkernote published"
      Then stdout lists "p/post.md → <app>/blog/<blogName>/p/post"
      When I run "tinkernote unpublish p/post.md"
      Then stdout is "unpublished p/post.md" and the public page is a 404
      And "tinkernote unpublish p/post.md" again prints "p/post.md is not published; nothing changed" and exits 0

    Scenario: A note over 1 MB is refused
      Given "p/big.md" holds 1,000,001 characters
      When I run "tinkernote publish p/big.md --yes"
      Then it exits 1 with "too large to publish" and nothing is published

  # ---------- sync ----------

  Rule: sync between a local folder and the vault

    Background:
      Given an empty local folder "<tmp>/sync"

    Scenario: First sync downloads and decrypts
      When I run "tinkernote sync <tmp>/sync --yes"
      Then stdout starts with "local:  <tmp>/sync" and "remote: /"
      And the table has a row "download (new)" for "a.md"
      And the summary line reads "1 downloaded, 0 uploaded, 0 timestamp-only, 0 unchanged"
      And "<tmp>/sync/a.md" is plaintext containing "cli-phrase-a" with the server file's mtime
      And "<tmp>/sync/.sync-track" is JSON {"remoteDir":"","lastSyncAt":<seconds>}

    Scenario: A second sync with no changes does nothing
      Given a completed first sync
      When I run "tinkernote sync <tmp>/sync --yes"
      Then stdout contains "Nothing to sync — everything is up to date."
      # With a vault, size is never used as a shortcut (ciphertext length ≠ plaintext length), so an
      # unchanged encrypted note must not be reported as a conflict.

    Scenario: A local edit uploads encrypted
      Given a completed first sync
      When I append "local-edit" to "<tmp>/sync/a.md" and run "tinkernote sync <tmp>/sync --yes"
      Then the table has "upload (updated)" for "a.md"
      And "a.md" on disk is an envelope that the browser shows with "local-edit"

    Scenario: --dry-run changes nothing
      Given "<tmp>/sync/new-local.md" exists and was never synced
      When I run "tinkernote sync <tmp>/sync --dry-run"
      Then stdout ends with "[dry-run] 1 to download, 1 to upload, 0 conflict(s), 0 unchanged"
      And no note was written on either side
      And ".sync-track", if created, has no "lastSyncAt" (dry-run still records the scope)

    Scenario: Without --yes and without a terminal, sync refuses
      Given there is at least one pending change
      When I run "tinkernote sync <tmp>/sync" with stdin not a TTY
      Then it exits 2 with "Proceed with <n> change(s)? [y/N]" and "Refusing to proceed without a terminal — pass --yes to confirm non-interactively."

    Scenario: A divergent edit is a conflict and --yes does not settle it
      Given a completed first sync
      And "a.md" is edited locally to "L" and in the browser to "S"
      When I run "tinkernote sync <tmp>/sync --yes"
      Then stdout contains "1 file(s) changed on both sides — these are NOT synced automatically:"
      And the conflict table has headers "PATH  LOCAL SIZE  SERVER SIZE  LOCAL MODIFIED  SERVER MODIFIED"
      And stderr contains "Left 1 conflict(s) untouched — no terminal to ask."
      And the summary ends with ", 1 conflict(s) left unresolved"
      And both copies are unchanged

    Scenario Outline: --prefer settles every conflict
      Given the conflict above
      When I run "tinkernote sync <tmp>/sync --yes --prefer <side>"
      Then stdout contains "Resolving 1 conflict(s) in favour of <side>."
      And both copies now read "<winner>"

      Examples:
        | side   | winner |
        | local  | L      |
        | server | S      |

    Scenario: An invalid --prefer is rejected
      When I run "tinkernote sync <tmp>/sync --prefer both"
      Then it exits 2 with '--prefer must be "local" or "server" (got "both")'

    Scenario: Identical content with a different mtime is only touched
      Given a completed first sync
      And I `touch` "<tmp>/sync/a.md" without changing its bytes, and the server copy is re-saved unchanged
      When I run "tinkernote sync <tmp>/sync --yes"
      Then the table has "touch (identical)" for "a.md" and nothing is uploaded or downloaded

    Scenario: sync never deletes
      Given a completed first sync
      When "a.md" is deleted on the server and I run "tinkernote sync <tmp>/sync --yes"
      Then the table has "upload (new)" for "a.md" and the note is recreated on the server
      When instead "<tmp>/sync/a.md" is deleted locally and I sync
      Then it is downloaded again ("download (new)")

    Scenario: A remote subfolder is remembered in .sync-track
      Given the vault has "work/w.md" and "home/h.md"
      When I run "tinkernote sync <tmp>/work -r work --yes"
      Then only "w.md" is downloaded to "<tmp>/work/w.md"
      And "<tmp>/work/.sync-track" has "remoteDir": "work"
      When I run "tinkernote sync <tmp>/work --dry-run"
      Then stdout shows "remote: work"

    Scenario: An unreadable .sync-track is a hard error
      Given "<tmp>/sync/.sync-track" contains "not json"
      When I run "tinkernote sync <tmp>/sync --yes"
      Then it exits 2 and stderr starts with "Cannot read" and contains "(not valid JSON)"
      When I run "tinkernote sync <tmp>/sync \"\" --yes"
      Then it succeeds and rewrites ".sync-track"

    Scenario: --json implies --yes and prints a summary object
      When I run "tinkernote sync <tmp>/sync --json"
      Then stdout is JSON with keys localDir, remoteDir, dryRun, downloaded, uploaded, touched, unchanged, conflicts, actions, unresolvedConflicts

    @manual
    Scenario: Conflicts are resolved one by one at a terminal
      Given a conflict on "a.md" and an interactive terminal
      When I run "tinkernote sync <dir>" and answer "y" to "Proceed with …"
      Then I am asked "  a.md — keep [l]ocal, [s]erver, or [Enter] to skip? "
      And a bare Enter skips it

  # ---------- bearer authentication and key lifecycle ----------

  @api
  Scenario: The proxy lets a bearer request through to route-level verification
    When I GET /api/version with header "Authorization: Bearer not-a-jwt" and no cookie
    Then the response is 401 {"error":"Invalid API key"}
    And the same request with no Authorization header returns 401 {"error":"Unauthorized"}

  @api
  Scenario: The version endpoint advertises e2ee
    When I GET /api/version with a valid bearer token
    Then the response is 200 with "version" equal to package.json "version" and "features" containing "e2ee-v1"

  @api
  Scenario: A captured assertion expires
    Given I capture the Authorization header of one CLI request
    When I replay it 151 seconds later (exp is iat+120, plus 30 s clock skew)
    Then the response is 401 "Invalid API key"

  Scenario: Revoking a key cuts off access and decryption immediately
    When I revoke "test-cli" in "Manage API Keys" (confirm "Revoke this key? Any CLI using it will stop working immediately.")
    Then ".vault.json" wraps.devices no longer has its key id
    And ".api-keys.json" marks it "revoked": true with a "revokedAt"
    And "tinkernote whoami" exits 1 with "Invalid API key (401)"

  Scenario: An expired key is refused
    Given I set "expiresAt" of "test-cli" in ".api-keys.json" to a past ISO time
    When I run "tinkernote ls"
    Then it exits 1 with "Invalid API key (401)"

  Scenario: An unapproved user loses CLI access
    Given I set the user's "approval" in ".users.json" to "pending"
    When I run "tinkernote ls"
    Then it exits 1 with "Account is not approved (403)"

  Scenario: A rotated vault invalidates the key's wrap
    Given the Vault Key was rotated in "Vault Security" after the key was minted, without keeping the "test-cli" device
    When I run "tinkernote cat a.md"
    Then it exits 2 with "This key has no wrap for this vault — it was revoked, or the vault was rotated since this key was minted."

  Scenario: Writes made with a key are attributed in the activity log
    When I run "tinkernote write audit.md --content x"
    Then "<user dir>/.audit.json" has an entry with "action": "create", "path": "audit.md", "via": "api-key", "keyId": <id>, "keyLabel": "test-cli"
    And Settings → "Recent changes" lists it

  @api
  Scenario: Server-side search is refused for a zero-knowledge vault
    # A server-managed vault is searched server-side — see 07.
    When I GET "/api/search?q=cli" with a session or a bearer token
    Then the response is 409 {"error":"vault-encrypted"}

  # ---------- legible refusals ----------

  @api
  Scenario Outline: The CLI turns vault refusals into advice
    # connected-lib/src/api.ts#describeApiError, exercised by pointing the CLI at a stub that answers 409.
    When the server answers a write with 409 {"error":"<code>"}
    Then the CLI exits 1 and stderr contains "<text>"

    Examples:
      | code                  | text                                                                                   |
      | vault-encrypted       | This vault is end-to-end encrypted and this client sent plaintext.                     |
      | no-vault              | The server holds no vault for this account, so it refused an encrypted note.           |
      | enrollment-incomplete | Encryption enrollment is not finished: plaintext notes remain.                          |
      | stale-vault           | The vault's key changed (rotated, or encryption was turned off and on) since this client read it. Retry. |

  @api
  Scenario: A write encrypted under a replaced key is refused by the server
    Given the vault is at gen 2 and "a.md" exists
    When I PUT /api/files {"path":"a.md","content":<an envelope with gen 1>} with a valid bearer token
    Then the response is 409 "stale-vault" with "vaultGen" 2 and "a.md" on disk is unchanged

  Scenario: write re-reads the vault once after a vault change
    # VaultSession.writeNote: on a vault refusal it invalidates its cached vault and encrypts again, once.
    Given the CLI process cached the vault at gen 1 (a long-running "tinkernote mcp" or a script using the library)
    And the Vault Key was rotated in the browser keeping the CLI's device wrap
    When the CLI writes "a.md" and the first PUT is refused with 409 "stale-vault"
    Then it re-reads GET /api/vault and retries once with an envelope at the new gen
    And the write succeeds and "a.md" on disk has "gen: <new gen>"

  Scenario: cat reports a note that cannot be decrypted
    Given I corrupt one base64url character in the body of "a.md" on disk
    When I run "tinkernote cat a.md"
    Then it exits 2 with a message starting "Failed to decrypt"
    And "tinkernote search cli-phrase" still lists the other notes (an undecryptable note is skipped, not fatal)

  # ---------- logout ----------
  # `tinkernote logout` scenarios live in 08-mcp-cli-auth-and-install.feature (single owner, avoids drift).

  # ---------- key store integrity ----------

  @api
  Scenario: Concurrent bearer requests never fail with 401
    # Regression for eab68a6: .api-keys.json was written in place, so a request could read it half-written
    # (parsed as {}) and answer 401 for a valid key; writes are now temp-file + rename.
    When I fire 40 concurrent GET /api/version requests, each with its own freshly minted assertion for one key
    Then every response is 200

  @api
  Scenario: A corrupt key store fails loudly instead of being wiped
    Given I replace ORGANIZER_DIR/.api-keys.json with the text "not json"
    When I GET /api/version with a valid bearer token
    Then the response is 401 (the lookup fails closed)
    And "POST /api/keys" with a session returns 500
    And ORGANIZER_DIR/.api-keys.json still contains exactly "not json" (it was not overwritten with "{}")
    # Restore the file from a backup before continuing.

  @api
  Scenario: Parallel key creation keeps every key
    When I POST /api/keys with a session 5 times at once, with labels "k1".."k5"
    Then every response is 200 and GET /api/keys lists all 5 labels
    And ".users.json" apiKeyIds holds all 5 ids

  @api
  Scenario: lastUsedAt is stamped at most once a minute
    Given a key whose "lastUsedAt" is absent
    When I make 5 requests in 5 seconds with it
    Then GET /api/keys shows one "lastUsedAt" and it does not change between those requests
    # lib/apiKeyStore.ts#touchApiKey throttles the whole-store rewrite to once per key per minute.

  @api
  Scenario Outline: /api/keys validates its input
    When I send <request> with a session
    Then the response is <status> with error "<error>"

    Examples:
      | request                                   | status | error             |
      | POST /api/keys {"label":"   "}            | 400    | label is required |
      | POST /api/keys {}                         | 400    | label is required |
      | DELETE /api/keys (no id)                  | 400    | id is required    |
      | DELETE /api/keys?id=nope                  | 404    | Key not found     |

  # ---------- the modal ----------

  @ui
  Scenario: A wrong Vault Password does not lock an unlocked session
    # keyring.trustThisDeviceWithPassword "reproof": a re-proof on an unlocked session leaves the lock state alone.
    Given I am unlocked and "Manage API Keys" is open
    When I enter label "x" with a wrong Vault Password and click "Generate key"
    Then I see "incorrect vault password" inside the modal
    And the modal stays open, no "Unlock your vault" gate appears, and the file tree is still visible

  @ui
  Scenario: A correct re-proof keeps the modal and the one-time token on screen
    When I enter label "y" with the correct Vault Password and click "Generate key"
    Then the "Save this now — the key will not be shown again." panel with the tnk_ token is shown
    And the app behind the modal did not remount (the sidebar scroll position and open note are unchanged)

  @ui
  Scenario: Escape closes the API Keys modal
    Given "Manage API Keys" is open
    When I press Escape
    Then the modal closes

  @ui
  Scenario: The token is shown once and is a password
    Given I generated key "once"
    When I click "Done" and reopen "Manage API Keys"
    Then the list shows "once" with its created date and no token or private key anywhere in the DOM
    And GET /api/keys never returns "privateKey" or "token" for any key

  @ui
  Scenario: Key modal fits a phone viewport
    Given the viewport is 375x667
    When I open "Manage API Keys"
    Then the label, Vault Password and expiry fields, the "Generate key" button and the key list are reachable by scrolling inside the modal
