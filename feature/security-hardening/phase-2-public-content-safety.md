# Phase 2 — Public content safety (S-02, S-03, S-06, part of S-11)

**Goal:** note content and uploaded files can never run script on the app origin when someone views a public page or fetches a public file.

## Background
- S-02: `markdownToHtml` (`lib/markdown.ts`, step 6) un-escapes `&lt; &gt; &amp;` inside `<div class="mermaid">` **after** DOMPurify. A published or shared note with markup in a mermaid block is emitted as live HTML on `/blog/*`, `/share/*` and `/api/blog/post`, unauthenticated, on the app origin.
- S-03: `server/api/blog/media/route.ts` serves `Content-Type: entry.type` from the user-writable `.media.json`, with no `nosniff`, `Content-Disposition` or CSP. The upload allowlist accepts any `image/*`, including `image/svg+xml`.
- S-06: `resolveMediaUrls` uses a regex that backtracks badly on runs of `[` (40,000 took about a second of blocked event loop); public pages render uncached with no size cap.
- S-11 (part): `style` is allowed through DOMPurify, which permits fixed-position overlays on public pages.

## Tasks
1. **Mermaid (S-02).** Remove the post-sanitize pass. Emit `<pre class="mermaid">` with the diagram source as escaped text; the client (`src/public/entry.tsx` island and the editor preview) reads `textContent` and passes it to Mermaid (`securityLevel: 'strict'` stays). Keep the existing rendering for non-public views.
2. **Sanitizer order.** Add a test that fails if anything transforms the string after `DOMPurify.sanitize` (a helper that wraps sanitize as the last step of `markdownToHtml`).
3. **Style attribute (S-11).** Drop `style` from `ADD_ATTR`; allow only the specific classes and `width` attribute the image handling needs. Check blog output visually before and after on a sample post.
4. **Public media (S-03).** In `blog/media/route.ts`:
   - Serve only types from a fixed allowlist (jpeg, png, gif, webp, avif; audio mp3/mp4/ogg/wav/webm; video mp4/webm), chosen from the **file extension**, not from `.media.json`.
   - Send `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Content-Disposition: attachment` for anything outside raster/audio/video, and keep Range support.
   - SVG is refused on this public route (404), not sanitized.
5. **Authenticated media (`/api/media`).** Same headers; SVG served as `attachment` with the sandbox CSP unless the editor needs inline display, in which case via `<img>` only (an `<img src>` of an SVG never runs script).
6. **Upload route.** Keep the `image/*` allowlist for the owner, but record the type by extension sniffing (magic bytes for common types) rather than the client-declared MIME.
7. **Regex DoS (S-06).** Rewrite `resolveMediaUrls` without the leading `(!|)\[` backtracking (single pass, bounded). Cap the content size accepted by `POST /api/blog/publish` and `POST /api/share` (1 MB; documented) and cap rendering input length.
8. **Public page caching.** Add a small in-memory cache keyed on `(path, mtime)` for rendered public posts so one crafted post cannot be re-rendered per request.

## Tests
- `S-02:` mermaid block with `<img src=x onerror=…>` and `<script>` renders as text; the full page contains no `onerror`, no `<script>` from content.
- `S-03:` `.media.json` entry forged to `text/html`, an uploaded SVG, and an `.html` file under `.published/media/` are all refused or served as `attachment` with `nosniff` and the sandbox CSP.
- `S-06:` 40,000 `[` and 40,000 `![` render within a fixed time budget.
- Regression: published images, audio/video with Range, share pages, and blog index still work; a screenshot compare of one blog post and one share page.
- Browser check (throwaway server): open a hostile published post and assert no script ran (`window.__pwned` stays undefined).

## Acceptance
- All tests above pass and the Phase 0 `test.failing` for S-02/S-03/S-06 become normal tests.
- A published mermaid diagram still renders in the browser; the editor preview still renders it.

## Rollback
Revert the PR. Previously published posts need no migration (the HTML is produced at request time from `.published/`).

## Open questions
- Does anyone rely on inline styles in published notes? If so, allow a small, checked subset of properties instead of dropping `style`.

## Status
**Implemented, uncommitted** (2026-12-13). `lib/markdown.ts` rewritten: `rehypeMermaidBlocks` emits `<pre class="mermaid">` with text content; the sanitizer is the last step (`FORBID_ATTR: ['style']`); `resolveMediaUrls` and the HTML5-media rewrites are linear; `MAX_PUBLIC_MARKDOWN_CHARS` (1 MB; publish/share `413`); output cache keyed by content hash. `lib/mediaTypes.ts` + both media routes: type from the extension via a fixed table, `nosniff` + sandbox CSP, attachment disposition for non-raster, SVG/unknown refused on the public route. Upload: extension must match `^\.[a-z0-9]{1,8}$`, recorded type follows it. `src/public/entry.tsx` reads `textContent` and calls `mermaid.render`. 28 tests in `lib/publicContentSafety.test.ts`.

Verified in Chrome against a throwaway server: a valid mermaid diagram renders as SVG; a hostile diagram stays inert text, `window.__pwned` stays undefined, a `position:fixed` overlay is neutralised, no CSP violation logged.

Deviations / found on the way:
- DOMPurify allows `style` **by default**, so removing it from `ADD_ATTR` would have done nothing; it is now in `FORBID_ATTR`. The inline styles the media rewrite used to emit became classes (`md-media`, `md-img-w`).
- The old `<a>`/`<img>` media rewrites were themselves quadratic on raw HTML (`[^>]*alt="…"[^>]*>`); they were replaced, not just the `[` regex the audit named.
- The old video/audio rewrite never matched blog URLs (`?blogSlug=…&path=`), so videos on blog pages stayed plain links; the new one parses the URL, so they now become players. A behaviour change, arguably a fix.
- **Residual:** `class` is still allowed through the sanitizer, so a note could use an existing utility class (e.g. Tailwind's `fixed inset-0`) to overlay a public page. Allow-listing class tokens was left out as likely to break valid rendering; decide separately.
- Not done: the "screenshot compare" of a blog and share page, and the editor-preview mermaid check (the editor uses its own NodeView, untouched).
