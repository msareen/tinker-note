# Covers: hooks/useSyncLoop.ts, lib/noteCache.ts, lib/docCache.ts, lib/db.ts, lib/mutationQueue.ts,
#   lib/offlineMutations.ts, lib/manifest.ts, server/api/manifest/route.ts, lib/syncPause.ts,
#   server/api/files/route.ts (PUT mtime), lib/vaultChange.ts, lib/vaultWriteGuard.ts,
#   store/vaultStore.ts (checkVault), lib/crypto/keyring.ts (getSessionGen)
#
# IndexedDB: database "tinker-note-docs"; stores "notes" (keyPath "path": path, content, mtime,
#   syncedAt, dirty), "documents", "mutations" (autoIncrement id: kind, path|oldPath/newPath, content, ts),
#   "meta" (key "lastSync": manifestFetchedAt, piOnline, lastError, pendingMutations), "vault".
# Sync runs on mount, every 30 s, and on the window "online" event. To force a sync from the runner,
#   evaluate `window.dispatchEvent(new Event('online'))`; do not reload (reload re-locks the vault).
# Offline = playwright `context.setOffline(true)` (fetch then throws TypeError, which is what queues a
#   mutation). To fail one endpoint while staying online use `page.route(<url>, r => r.abort())`
#   (network error → retry) or `r.fulfill({status: 500})` (HTTP error → dropped).
# There is no Lock button; "lock the vault" below means reload the page on an untrusted device.

@ui
Feature: Offline sync of an encrypted vault

  Background:
    Given a fresh vault dir
    And an unlocked, fully-enrolled vault with notes "a.md".."e.md"
    And one sync has completed (meta "lastSync".piOnline is true)

  @smoke
  Scenario: IndexedDB holds ciphertext at rest
    When I read every record of store "notes"
    Then every "content" is an envelope
    And none contains the plaintext of any note

  Scenario: A sync runs in a fixed order
    Given while offline I created "new.md" and edited "a.md" without the server receiving either
    When I go online and record requests
    Then the requests appear in this order:
      | step | request                                                |
      | 1    | GET /api/manifest                                      |
      | 2    | (no request) the manifest's "vault" summary is compared with this tab's vault |
      | 3    | POST /api/files for "new.md" (queued mutation replay)  |
      | 4    | PUT /api/files for each dirty note, including "a.md"   |
      | 5    | GET /api/files?path=… only for notes newer on the server |

  Scenario: Edit offline then sync
    Given the browser goes offline
    When I edit "a.md" to contain "offline-edit-1"
    And I go online and force a sync
    Then "a.md" on disk is a single envelope (line 2 is "tnk: 1", no nested "---\ntnk:" in the body)
    And opening "a.md" shows "offline-edit-1"
    And the "notes" record for "a.md" has dirty false

  Scenario: An offline push keeps the time of the edit
    Given the browser goes offline at time T
    When I edit "b.md" and wait 90 seconds before going online
    Then after sync the on-disk mtime of "b.md" is within a few seconds of T, not of the push

  @two-clients
  Scenario: A dirty local copy beats a newer server copy
    Given client A is offline with an unsaved edit "from-A" in "a.md"
    And client B then saves "from-B" in "a.md"
    When A goes online and syncs
    Then "a.md" on the server decrypts to "from-A"
    # Dirty beats mtime: A pushes its dirty note (step 3) before diffing, and a dirty note is never pulled.

  @two-clients
  Scenario: A clean local copy is updated from a newer server copy
    Given A has "c.md" cached clean
    When B saves "c.md" with "from-B"
    And A forces a sync, closes the "c.md" tab and opens "c.md" again
    Then A shows "from-B"

  Scenario: Offline create is replayed as an envelope
    Given offline, I create "new.md" with text "made-offline"
    Then store "mutations" holds one record with kind "createFile" and path "new.md" whose content is an envelope
    When I go online and force a sync
    Then store "mutations" is empty
    And "new.md" exists on disk as an envelope that decrypts to "made-offline"

  Scenario: A replay answered 404 or 409 is dropped as already resolved
    Given offline, I create "dup.md"
    And meanwhile "dup.md" was created on the server by another client
    When I go online and force a sync
    Then the replayed POST /api/files returns 409 with a body that is NOT a vault refusal (not "no-vault", "stale-vault" or "vault-encrypted")
    And store "mutations" is empty
    And the console shows a warning containing "treating as resolved"

  Scenario: A replay refused because the vault changed is kept, not dropped
    # The vault guardrails also answer 409; treating those as "already exists" would silently lose the note.
    Given offline, I create "late-note.md" while a second device rotates the Vault Key
    When I go online and force a sync and the replayed POST /api/files returns 409 "stale-vault"
    Then the createFile mutation for "late-note.md" is removed from store "mutations" (its dirty cached copy is re-encrypted and pushed instead)
    And the "notes" record for "late-note.md" is still present with dirty true until a later sync pushes it
    And the warning toast "Encryption settings changed on another device. Unlock again to continue — unsynced edits are kept." is shown

  Scenario: A non-create mutation refused for a vault change is retried
    Given offline, I rename "a.md" to "r.md" and a second device then turns encryption off
    When I go online and the replayed POST /api/files/rename returns 409 "no-vault"
    Then the mutation stays in store "mutations" and the drain aborts (meta lastError "Offline replay interrupted")

  @two-clients
  Scenario: The sync loop notices a rotation without any save
    Given A and B are unlocked at gen 1
    When B rotates the Vault Key (gen 2) and A's sync loop runs
    Then GET /api/manifest returns "vault": { "gen": 2, "access": "zero-knowledge" } to A
    And A makes no PUT /api/files or replay request in that tick
    And A shows the warning toast and re-checks the vault (silent unlock if trusted, else "Unlock your vault")

  @two-clients
  Scenario: Unsynced edits survive a vault change and are re-encrypted
    Given A is offline with an unsaved edit "kept-edit" in "a.md" and B rotates the Vault Key
    When A goes online and syncs, then unlocks
    Then A shows the info toast "1 unsynced note kept and will sync shortly."
    And the "notes" record for "a.md" is an envelope with gen 2 and dirty true
    And after the next sync "a.md" on the server is an envelope with gen 2 that decrypts to text containing "kept-edit"
    # Rescued plaintext is held in memory only: while A is locked, no IndexedDB record contains "kept-edit".

  Scenario: An envelope encrypted under an old key is never pushed
    # hooks/useSyncLoop.ts#isStaleEnvelope: a dirty note whose envelope gen is below this tab's key gen (or the tab is locked) stays unsynced.
    Given a dirty "notes" record for "a.md" holds an envelope with gen 1 while this tab's key is gen 2
    When I force a sync
    Then no PUT /api/files for "a.md" is sent
    And the console shows one warning containing "unsynced copy is encrypted with an old key" (once per path, not every tick)

  Scenario: A sync with an older server (no vault field) does not lock
    # vaultSummaryDiffers returns false when the manifest has no "vault" key.
    Given GET /api/manifest is fulfilled with a body lacking "vault"
    When I force a sync
    Then the tab stays unlocked and the sync completes normally

  Scenario: A network error aborts the drain and keeps the order
    Given offline, I create "q1.md" and then "q2.md"
    And POST /api/files is route-aborted
    When I go online and force a sync
    Then store "mutations" still holds "q1.md" then "q2.md"
    And meta "lastSync" has lastError "Offline replay interrupted" and piOnline false
    And no PUT /api/files was sent in that sync
    When I remove the route and force a sync
    Then "q1.md" is created on the server before "q2.md" and the queue is empty

  Scenario: Any other HTTP error drops the mutation so the queue cannot wedge
    Given offline, I create "bad.md" and then "good.md"
    And POST /api/files for "bad.md" is fulfilled with status 500
    When I go online and force a sync
    Then the console shows "[syncLoop] mutation createFile failed: HTTP 500"
    And "good.md" is created and store "mutations" is empty

  Scenario: An unreachable server is recorded, not thrown
    Given GET /api/manifest is route-aborted
    When I force a sync
    Then meta "lastSync" has piOnline false and a non-empty lastError
    And no other /api request is made by that sync

  Scenario: Remote deletion removes a clean local copy
    When "d.md" is deleted on the server via DELETE /api/files?path=d.md
    And I force a sync
    Then store "notes" has no record "d.md"

  Scenario: A dirty note missing from the server is re-pushed
    Given offline, I edit "e.md"
    And meanwhile "e.md" is deleted on the server
    When I go online and force a sync
    Then "e.md" exists on the server again as an envelope with my edit

  Scenario: A locked vault never surfaces cached ciphertext
    When I reload the page
    Then the unlock gate (heading "Unlock your vault") covers the app
    And no element on the page contains "tnk:"

  Scenario: Sync starts only after unlock
    When I reload and record requests while the unlock gate is shown for 40 seconds
    Then no request to "/api/manifest" or "/api/files" is made
    When I unlock
    Then GET /api/manifest is requested

  Scenario: Sync is skipped while a vault conversion holds the pause
    # See 05 "The sync loop is paused during conversion"; runSync returns early while paused.
    Then no GET /api/manifest is sent while "Encrypt existing notes" or "Disable encryption" runs

  @api
  Scenario: The manifest lists paths and mtimes only
    When I GET "/api/manifest"
    Then the response is 200 with "notes" mapping each note path to {"mtime": <seconds>} and a "generatedAt"
    And it contains no content and no hidden ("."-prefixed) paths
    And it has "vault": { "gen": <number>, "access": "zero-knowledge" } for an encrypted vault

  @api
  Scenario: The manifest's vault summary is read fresh, not from the 15 s cache
    Given I GET "/api/manifest" and note "vault".gen G
    When the vault is rotated (PUT /api/vault with gen G+1) and I GET "/api/manifest" again within 15 seconds
    Then "vault".gen is G+1 even though "notes" may be the cached listing

  @api
  Scenario: The manifest says null for an account with no vault
    Given the account has no ".vault.json"
    When I GET "/api/manifest"
    Then "vault" is null (not absent)

  @api
  Scenario: Manifest requires authentication
    When I GET "/api/manifest" with no session
    Then the response is 401 {"error":"Unauthorized"}
