# Phase 9 — Desktop connected mode (browser sign-in, credential held by the main process) and folder import.
# Source: desktop/src/main/{auth,authIpc,bearer,credentials,proxy}.ts, desktop/src/renderer/SignIn.tsx,
#         lib/importToVault.ts, lib/dropEntries.ts, lib/importToVaultEnv.ts, hooks/useAppShellCore.ts#handleDrop
# Runs: desktop/e2e/{connected,auth,import}.mjs against a throwaway server (E2E_SERVER, E2E_ORGANIZER).
# Unit coverage: desktop/src/main/desktop.test.ts, lib/importToVault.test.ts, lib/dropEntries.test.ts

Feature: Desktop sign-in and import

  @smoke @desktop
  Scenario: Browser sign-in
    Given the app is connected to a server and signed out
    Then the entry screen offers "Sign in with your browser" (and "Use password sign-in here instead")
    When I choose browser sign-in
    Then the system browser opens <server>/cli-auth with public keys, a state value and a loopback port
    And the link contains no private key or token
    And the app shows the verification code the page must show
    When the approved page redirects to the loopback port with the right state
    Then the app is signed in as that account

  @desktop @security
  Scenario: The credential never reaches the renderer
    Given I signed in with the browser flow
    Then credentials.bin on disk is encrypted (OS keychain) and holds no readable token or email
    And settings.json contains no secret and the log contains no token, key or assertion
    And requests are signed in the main process; the renderer's /api/auth/session answers with the credential's account

  @desktop
  Scenario: Survives a restart; no keychain means no persistence
    When I restart the app
    Then I am still signed in
    # With no OS keychain the credential is kept in memory only and never written (unit-tested)

  @desktop
  Scenario: Sign out revokes the key
    When I sign out
    Then the key is revoked on the server and credentials.bin is removed
    # If the server cannot be reached, nothing is removed and the user is told (unit-tested)

  @desktop
  Scenario: Password sign-in still works inside the app
    When I choose password sign-in, register and sign in
    Then the vault unlocks in one step and notes save as envelopes

  @smoke @desktop
  Scenario: Drop a folder into an encrypted vault
    Given an unlocked encrypted vault
    When I drop a folder "proj" with notes, a CSV and an image referenced as ![](img/p.png)
    Then on the server proj/a.md and proj/b.md exist as envelopes whose text is not readable
    And the CSV was not imported
    And the image was uploaded once as an encrypted attachment and the note links media://
    And opening the note shows the text and the image

  @desktop
  Scenario: Drop the same folder again (resume)
    When I drop the same folder again
    Then no "-2" duplicates appear and the image is not uploaded again

  Scenario Outline: Pipeline rules (unit tests, MemoryBackend)
    Then <rule>
    Examples:
      | rule                                                                              |
      | collisions follow replace / keep-both / skip, asked one at a time                 |
      | images inside code fences are not rewritten; missing or out-of-root ones are reported |
      | move removes the source only after a matching read-back                           |
      | an oversized or unreadable note fails alone, the batch continues                  |
      | at most 3 notes are in flight; cancel stops new work                              |

  @pending
  Scenario: Local and Vault panes, drag between them, "Save to vault…", Shift = move
    # Not built: the desktop app runs one backend at a time (Local or connected). The pipeline supports move.
  @pending
  Scenario: Collision prompt with "apply to all"
    # Not built in the UI: a drop keeps both copies (-2). The pipeline takes a policy function.
  @pending
  Scenario: Server-managed and plaintext vaults
    # Pipeline is mode-agnostic (encrypt is optional) but only the encrypted zero-knowledge case was run end to end.
  @pending
  Scenario: Account switcher; deep-link callback; paste-a-key fallback for pre-1.0 servers
