# Covers: components/layout/Breadcrumb.tsx (handlePublish/handleUnpublish/handleShare/handleUnshare),
#   components/layout/NoteMenu.tsx, hooks/useEditor.ts#redeclassifyIfNeeded, lib/blog.ts, lib/shares.ts,
#   app/api/blog/{publish,unpublish,post,media,config}/route.ts, app/api/share/route.ts,
#   app/blog/[blogSlug]/[...slug]/page.tsx, app/share/[token]/page.tsx, proxy.ts (public routes),
#   app/api/files/route.ts DELETE (unpublishes), lib/fileSystem.ts#resolveSafePath, lib/vaultWriteGuard.ts
#   (confirms publish/share never go through the note-write guard)
#
# Locating UI: open the note, click the "⋯" button (title "Note actions") in the note title bar; menu
#   items are "Publish" / "Unpublish", "Share link", "Unshare" (visible text). Both Publish and
#   Share link raise a native confirm(): accept with `dialog-accept`, decline with `dialog-dismiss`.
#   Unpublish and Unshare have no confirm. Published/shared notes show icons titled
#   "Published to blog" / "Shared via link" next to the title.
# Blog URL for note "<dir>/<name>.md" is "/blog/<blogSlug>/<dir>/<name>" (no ".md").
# Anonymous checks: use a separate browser context with no cookies (or curl without a cookie jar).
# On disk: published copy at "<user dir>/.published/<path>", index ".blog.json"; shared copy at
#   "<user dir>/.shared/<path>", index ".shares.json"; published media at ".published/media/<file>".

@ui
Feature: Declassified publishing and share links (Phase 5)

  Background:
    Given a fresh vault dir
    And an unlocked, fully-enrolled vault
    And my blog slug is "test-blog" (PUT /api/blog/config {"blogName":"test-blog"})
    And a note "post.md" containing "---\ntitle: Hello Post\n---\npublic-phrase-1"

  @smoke
  Scenario: Publish warns that the copy is not encrypted, then publishes
    When I open "post.md" and choose "⋯" → "Publish"
    Then a confirm dialog says "Publish this note?" and "This creates a public copy that is NOT end-to-end encrypted — it is readable by the server and by anyone with the link, even if your vault is encrypted."
    When I accept it
    Then POST /api/blog/publish returned 200
    And the title bar shows the "Published to blog" icon
    And "/blog/test-blog/post" renders "public-phrase-1" with title "Hello Post" for an anonymous visitor
    And "post.md" on disk is still an envelope
    And ".published/post.md" on disk is plaintext containing "public-phrase-1"
    And ".blog.json" has an entry with "page_path": "post.md" and "title": "Hello Post"

  Scenario: Declining the publish confirm does nothing
    When I choose "Publish" and dismiss the dialog
    Then no POST /api/blog/publish is sent
    And ".published/post.md" does not exist and "/blog/test-blog/post" returns 404

  Scenario: Edits re-declassify automatically on save
    Given "post.md" is published
    When I change the text to "public-phrase-2" and press Ctrl+S
    Then a POST /api/blog/publish follows the PUT /api/files
    And "/blog/test-blog/post" shows "public-phrase-2"
    And the ".blog.json" "published_date" is unchanged

  Scenario: Unpublish removes the public copy
    Given "post.md" is published
    When I choose "⋯" → "Unpublish"
    Then ".published/post.md" no longer exists and ".blog.json" has no "post.md" entry
    And "/blog/test-blog/post" returns 404
    And GET /api/blog/post?blogSlug=test-blog&path=post.md returns 404 "Not found"

  Scenario: Deleting a published note unpublishes it
    Given "post.md" is published
    When I delete "post.md" from the "⋯" menu
    Then ".published/post.md" no longer exists and "/blog/test-blog/post" returns 404

  Scenario: Share link
    When I choose "⋯" → "Share link"
    Then a confirm dialog says "Create a share link?" and "the copy behind it is NOT end-to-end encrypted, even if your vault is."
    When I accept it
    Then a dialog with heading "Share link" shows "Anyone with this link can read the note. It will not appear on the blog."
    And its read-only input holds "<origin>/share/<token>"
    And that URL renders "public-phrase-1" for an anonymous visitor
    And ".shared/post.md" on disk is plaintext and "post.md" is still an envelope
    And "/blog/test-blog/post" still returns 404

  Scenario: Re-sharing keeps the same token
    Given "post.md" is shared with token <t>
    When I choose "Share link" again and accept
    Then the dialog shows the same "/share/<t>"

  Scenario: Edits to a shared note re-declassify on save
    Given "post.md" is shared
    When I change the text to "shared-phrase-2" and press Ctrl+S
    Then "/share/<token>" shows "shared-phrase-2"

  Scenario: Unshare revokes the link
    Given "post.md" is shared with token <t>
    When I choose "⋯" → "Unshare"
    Then "/share/<t>" returns 404
    And ".shared/post.md" no longer exists and ".shares.json" has no entry for "post.md"

  Scenario: Declining the share confirm does nothing
    When I choose "Share link" and dismiss the dialog
    Then no POST /api/share is sent and no "Share link" dialog appears

  @api
  Scenario: Only media referenced by a published post is served publicly
    Given two uploaded images "<keep>.png" and "<other>.png" registered in ".media.json"
    And a published post whose body contains "![x](media://<keep>.png)"
    Then ".published/media/<keep>.png" exists and ".published/media/<other>.png" does not
    And an anonymous GET /api/blog/media?blogSlug=test-blog&path=<keep>.png returns 200
    And an anonymous GET /api/blog/media?blogSlug=test-blog&path=<other>.png returns 404 "Not found"
    And GET /api/blog/media?path=<keep>.png (no blogSlug) returns 400 "blogSlug is required"

  @api
  Scenario: Unpublishing leaves published media in place by design
    Given the post above is unpublished
    Then ".published/media/<keep>.png" still exists and is still served with 200

  @api
  Scenario: Public routes need no session; owner routes do
    Given there is no session
    Then GET "/blog/test-blog/post" and GET "/api/blog/post?blogSlug=test-blog&path=post.md" are not 401
    And POST /api/blog/publish, POST /api/blog/unpublish and POST /api/share return 401 {"error":"Unauthorized"}

  @api
  Scenario: Publish and share validate their bodies
    Then POST /api/blog/publish {"path":"post.md"} returns 400 "content required"
    And POST /api/share {"path":"post.md"} returns 400 "content is required"
    And DELETE /api/share with no path returns 400 "path is required"

  @pending
  Scenario: An encrypted attachment in a published post is publicly viewable
    # Not built: lib/blog.ts#copyReferencedMedia copies the raw ".media/<file>" bytes, which for an
    # encrypted vault are chunked AES-GCM ciphertext; the client never uploads a decrypted copy.
    Given an encrypted image referenced by "post.md"
    When I publish "post.md"
    Then "/blog/test-blog/post" shows the image decoded for an anonymous visitor

  @api
  Scenario: Publishing is not subject to the vault write guard
    # The declassified copy lives under ".published/", not in the vault, so a plaintext body is accepted
    # for a fully-enrolled vault, while the same body to POST /api/files is refused.
    When I POST /api/blog/publish {"path":"post.md","title":"Hello Post","content":"plain public text"}
    Then the response is 200 and ".published/post.md" holds "plain public text"
    And POST /api/files {"path":"direct.md","content":"plain public text"} returns 409 "vault-encrypted"

  @api
  Scenario: Publish and share refuse a path that escapes the user directory
    When I POST /api/blog/publish {"path":"../../evil.md","content":"x"}
    Then the response is not 2xx and no file named "evil.md" exists outside ORGANIZER_DIR/<user dir>/.published
    When I POST /api/share {"path":"../../evil.md","content":"x"}
    Then the response is not 2xx and nothing is written under ".shared/" for it

  @api
  Scenario: An unknown or oversized share token is a 404
    When an anonymous visitor GETs "/share/not-a-real-token"
    Then the response is 404
    When an anonymous visitor GETs "/share/" followed by 101 characters
    Then the response is 404

  @api
  Scenario: Share lookup reports the token or null
    Given "post.md" is not shared
    Then GET /api/share?path=post.md returns {"token":null}
    When "post.md" is shared with token <t>
    Then GET /api/share?path=post.md returns {"token":"<t>"}
    And GET /api/share (no path) returns 400 "path is required"

  @api
  Scenario: A remembered share token still works after the vault key is rotated
    # The shared copy is plaintext and independent of the Vault Key; rotation must not touch it.
    Given "post.md" is shared with token <t>
    When the Vault Key is rotated (feature 04)
    Then "/share/<t>" still renders "public-phrase-1" and ".shared/post.md" is byte-identical to before

  @ui
  Scenario: The publish and share confirms are keyboard-operable
    # They are native confirm() dialogs: Enter accepts and Escape dismisses.
    When I choose "Publish" and press Escape on the dialog
    Then no POST /api/blog/publish is sent
    When I choose "Publish" again and press Enter on the dialog
    Then POST /api/blog/publish returns 200

  @ui
  Scenario: The note menu is reachable on a phone viewport
    Given the viewport is 375x667
    When I open "post.md" and tap "⋯" (title "Note actions")
    Then the menu shows "Publish" and "Share link" fully inside the viewport
