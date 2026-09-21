# Phase 2 — Attachment encryption

**Status: ✅ Complete and verified. AI image transcription + HEIC-for-encrypted are explicit, documented gaps.**

## Scope (from `design.md`, §3j and the "Phase 2" line in §6)

> `lib/crypto/attachments.ts`; encrypt in `hooks/useMediaUpload.ts:37`; blob-URL layer behind
> `resolveMediaRefs` in `lib/editorMarkdown.ts:30`; update `ResizableImage.ts`, `AudioBlock.tsx`,
> `WysiwygPane.tsx:214`, `MediaCard.tsx:103`; `.media.json` gains wrapped keys; HEIC conversion and
> `/api/ai/transcribe-image` move client-side.

Full design context: §3j (chunking rationale, why Range matters, the display-path problem) in
`design.md`.

## What was built

- **`lib/crypto/attachments.ts`** — chunked (fixed 64 KiB `PLAINTEXT_CHUNK_SIZE`) AES-256-GCM.
  Each chunk gets its own nonce (`noncePrefix(8B) ‖ chunkIndex(4B)`) and AAD binding
  `mediaId:index:totalChunks`, so a chunk can't be replayed into another attachment, reordered, or
  silently dropped from the end without decryption failing. `decryptAttachment` also hard-checks the
  assembled length against the claimed `plaintextSize`. Stateless, like `records.ts` — takes the
  Attachment Key (`AK`) directly, never touches `VK`.
- **`lib/crypto/keyring.ts#encryptAttachmentUpload`/`decryptAttachmentDownload`** — the layer between
  `attachments.ts` and `VK_wrap`; `AK` is wrapped the same AES-KW way a note's Record Key is.
  `encryptAttachmentUpload` takes `mediaId` as a parameter (doesn't generate it) because the AAD has
  to bind an id the *client* already knows before the server assigns one — the client mints the UUID
  and `lib/photoNote.ts#saveMediaFile` uses it via `clientMediaId` instead of minting its own.
- **`MediaEntry.encryption`** (`types/api.ts`, `lib/media.ts`) — `{ wrappedKey, noncePrefix,
  chunkSize, plaintextSize, gen }`, opaque to the server. `app/api/media/upload/route.ts` treats
  these fields structurally only.
- **`hooks/useMediaUpload.ts`** — encrypts client-side (chunked) before upload, gated on
  `keyring.isUnlocked()` (plaintext vaults untouched). Sets the uploaded `Blob`'s type/filename to
  the *original* file's, not a generic type — the server's MIME checks and the stored
  `MediaEntry.type` both read the declared type, never the actual bytes.
- **The display path** (the risky part): `lib/crypto/mediaBlobCache.ts` intercepts at the rendered
  DOM element's `src`, swapped to a `blob:` URL after a JS fetch+decrypt, while `node.attrs.src` and
  the markdown serialization stay on the canonical `/api/media?path=...` form always — so TipTap's
  round-tripping and `resolveMediaRefs()`/`restoreMediaRefs()` never have to know encryption exists.
  Exposes `applyMediaSrc` (imperative, for TipTap NodeViews) and `useMediaSrc` (React hook, for
  `MediaCard.tsx`). `AudioBlock.tsx` gained a custom `addNodeView()` (it previously rendered
  declaratively via `renderHTML`, which gives no post-mount hook to swap `src` on).

## A real bug caught and fixed

Setting `element.src = blobUrl` reflects into the `src` *content attribute* too, so
`getAttribute('src')` stops returning the canonical URL. `WysiwygPane.tsx`'s image context-menu and
long-press handlers read the DOM directly via `getAttribute('src')` and would have silently written
a transient `blob:` URL into saved markdown. Fixed by having `applyMediaSrc()` stamp a separate
`data-media-src` attribute carrying the canonical URL, which those handlers now read instead.

## Verified

- 182 unit tests as of this phase (17 new for `attachments.ts`, 5 new for the keyring wrapping
  functions), `tsc --noEmit` clean, production build green.
- **Live E2E run**: created a real vault, uploaded a multi-chunk encrypted attachment through the
  actual HTTP route, confirmed the on-disk bytes under `.media/` are opaque ciphertext with zero
  trace of an embedded plaintext marker, fetched and decrypted it back byte-for-byte, and confirmed
  both AAD-mismatch and locked-vault decrypt failures throw correctly.

## Deferred (explicitly, not silently)

- **AI image transcription for encrypted attachments** — `POST /api/ai/transcribe-image` returns
  `501` for an attachment carrying `encryption` metadata, since transcribing it server-side would
  need the client to decrypt and POST plaintext bytes directly, which this pass didn't build (the
  request shape would need to change from "here's a filename" to "here are the bytes").
- **HEIC→JPEG transcoding for encrypted uploads** — `lib/photoNote.ts#saveMediaFile` skips it
  whenever `encryption` metadata is present; the client is responsible for converting *before*
  encrypting. Not implemented client-side in this pass. Flagged in the original design as a known
  gap regardless (Safari decodes HEIC natively in `<img>`, other browsers don't), so this isn't a
  new problem, just not newly solved either.
- A service-worker interceptor for the display path was considered and rejected (not deferred —
  actively decided against): `/api/*` stays `NetworkOnly` on purpose, and handing the Vault Key to a
  service worker would widen its exposure for no real gain over resolving blob URLs from the page.
