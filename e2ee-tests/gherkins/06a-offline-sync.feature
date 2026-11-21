# Covers: hooks/useSyncLoop.ts, lib/noteCache.ts, lib/docCache.ts, lib/db.ts, lib/mutationQueue.ts,
#   lib/offlineMutations.ts, lib/manifest.ts, app/api/manifest/route.ts, lib/syncPause.ts,
#   app/api/files/route.ts (PUT mtime)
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
      | 2    | POST /api/files for "new.md" (queued mutation replay)  |
      | 3    | PUT /api/files for each dirty note, including "a.md"   |
      | 4    | GET /api/files?path=… only for notes newer on the server |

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
    Then the replayed POST /api/files returns 409
    And store "mutations" is empty
    And the console shows a warning containing "treating as resolved"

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
