# Phase 10 — HTML view & inline editing

**Goal:** clicking a `.html` file renders it; simple documents can be edited inline and saved. Works in web (vault) and desktop (vault and Local). Design and threat model: `design.md` §5.

## Scope
New file type next to Markdown. Not publishable or shareable in v1. No script execution.

## Tasks
1. **File-type registry.** Replace the hard-coded `.md` filter (`fileCache`, manifest, file tree, search, rename/copy/recycle validators, `POST/PUT /api/files` name checks, CLI `ls/cat/write/sync`) with `lib/fileTypes.ts` (`md`, `html`, `htm`), each with a viewer/editor component and MIME. Hidden-file rules unchanged. The CLI/connected-lib changes ride the same registry so the CLI and MCP list/read/write `.html` too (CLI release note: a lib change is a CLI change). Server-side frontmatter injection stays Markdown-only.
2. **Open flow.** Tree row for `.html` shows a distinct icon; opening picks the HTML viewer, remembers the last mode per file type (`viewMode-html` in localStorage).
3. **Rendered mode.** Sandboxed `<iframe srcdoc>` with `sandbox=""` (no scripts, no same-origin, no top-navigation), CSP meta injected into the srcdoc `default-src 'none'; img-src data: blob: <media>; style-src 'unsafe-inline'; font-src data:`. Relative links/images: map `media://`/vault paths to blob URLs through the existing `mediaBlobCache` (encrypted attachments work), local mode maps through `local-media://`. External `https:` links open in the system browser, never inside the frame. Dark/light follows the app but the document's own colours are respected (a "force light" toggle).
4. **Source mode.** CodeMirror with `@codemirror/lang-html`, same toolbar-less behaviour as Code mode, autosave pipeline identical.
5. **Inline edit mode.**
   - *Eligibility check* (pure function, heavily tested): parse with `parse5`/DOM parser; refuse (Edit disabled, reason shown, Source still available) when the doc has `<script>`, inline `on*` handlers, `<iframe>/<object>/<embed>`, `<template>`, shadow DOM markers, `contenteditable` already, or exceeds a size limit.
   - *Editing surface:* same iframe, `designMode`-style editing on `body`, minimal toolbar (bold, italic, underline, link, headings, lists, undo/redo); paste as plain text unless inline formatting is whitelisted; Enter/Backspace behaviours normalised.
   - *Save without re-serialising the world:* keep the original parse tree, map edited nodes back by stable path, and patch only text/inline nodes and the specific attributes the toolbar can set; doctype, `<head>`, comments, attribute order, entities and whitespace outside edited nodes stay byte-identical. If a mutation cannot be mapped, fall back to "save disabled — switch to Source" instead of a lossy write.
   - Dirty marker, `Ctrl+S`, autosave, and the offline queue behave as for Markdown. First save in a session writes a safety copy (recycle bin in a vault, `.bak` in Local).
6. **Encrypted vaults:** nothing special server-side (envelope is opaque, `isEnvelope` check is extension-agnostic); verify decrypt-before-render and encrypt-on-save; the render path must never put plaintext into IndexedDB outside the existing encrypted caches.
7. **Search:** `.html` content indexed as text (tags stripped for snippets) in local decrypted search and server plaintext search.
8. **Security review before merge:** try to break out of the sandbox (script injection via `srcdoc`, `<meta refresh>`, `<base href>`, `javascript:` links, form submission, CSS exfiltration with `url()`, SVG scripts). Strip or neutralise `<base>`, `<meta http-equiv>`, `<form action>` in the *render copy* only (the stored file is never altered by sanitising).
9. Gherkin + suites on `web-prod`, `desktop-connected`, `desktop-local`: new `16-html-view-and-editing.feature` (render, mode switch, eligibility refusals, round-trip fidelity, encrypted vault, desktop Local).

## Acceptance
- Corpus of ≥ 25 real-world HTML files (static pages, email templates, Pandoc/Quarto output, a saved web page, one with scripts, one malformed): render doesn't throw; edit-eligible ones round-trip with a **no-op edit producing a byte-identical file** and a text edit producing a minimal diff.
- Sandbox tests: a document containing every escape attempt in task 8 cannot execute code or read the parent (assert via a canary in the parent `window`).
- All existing Markdown scenarios unchanged (registry refactor is behaviour-neutral for `.md`).

## Rollback
Registry keeps `md` as default; removing `html` from the registry hides the feature.

## Open questions
- Allow opt-in script execution for a trusted local HTML file (desktop Local only)? Recommendation: not in v1.
- A WYSIWYG for complex layouts is a non-goal; Source mode is the escape hatch.

## Status (react-migration branch)

**Built and verified**
- File-type registry (`lib/fileTypes.ts`, mirrored byte-for-byte in `connected-lib/src/fileTypes.ts`, test asserts they match) replacing every `.md` filter across server, client, CLI sync and MCP; frontmatter injection stays Markdown-only. Markdown behaviour unchanged (full suite: 639 pass).
- `lib/html/`: `parseSource` (parse5 with source offsets), `eligibility`, byte-preserving `patch`, `renderCopy` (CSP + hazard removal on the render copy only), `mediaResolve` (vault attachments → `blob:`, decrypting for encrypted vaults). 35 unit tests over a 28-document corpus (`lib/html/__corpus__/`): every doc parses and renders without hazards; a no-op edit is byte-identical for all 28; a text edit changes exactly that node's bytes; insert/remove/retag/link edits touch only their own range.
- UI: `HtmlPane` (Rendered / Edit), Source mode (CodeMirror `lang-html`), mode menu, `viewMode-html` persisted separately; wired into desktop and mobile shells.
- Real-browser checks (Playwright, throwaway server + vault): rendering in a `sandbox=""` frame; Edit → type → Ctrl+S produced a one-line diff with correct escaping; a page with scripts is refused for Edit with the reason shown, Source works and the file is untouched. Sandbox harness: a document with script, `on*` handlers, `javascript:` links, `<base>`, meta refresh, form action, iframe, SVG script and CSS `@import`/`url()` run as render copy *and* as raw source behind only CSP + sandbox — parent canary never set, parent URL unchanged, canary server received zero requests.
- Two bugs found by the real-browser run and fixed: `contenteditable` on `<body>` made the whole body rewrite (now `designMode`); the frame reloaded under the caret after the first keystroke (memo dependency).

**Not done / not verified**
- Editing toolbar (bold/italic/links/headings…): only the browser's own Ctrl+B/I/U work inside the frame.
- Safety copy on first save; distinct tree icon for `.html`; "force light" toggle UI (the render copy supports it and is on in light theme).
- Creating a new `.html` note from the sidebar (Markdown-only; HTML arrives via sync, CLI, or files already in the vault).
- Rendered-mode external link opening (`allow-popups`) and `media://` image display were not exercised in a browser; encrypted-vault HTML edit/save and the `desktop-*` suites were not run.
- Gherkin `16-html-view-and-editing.feature` is written, not executed as a whole.
