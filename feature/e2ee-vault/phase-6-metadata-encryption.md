# Phase 6 — Metadata encryption

**Status: 🛑 Not building — explicit decision, confirmed by the user, not just "unscheduled."**
**Does not exist today.** Filenames, folder structure, sizes, and modification times remain
visible to the server for every vault, encrypted or not.

Decision, and the reasoning behind it: hiding filenames would mean the server could no longer
answer "what files exist" or "what's this one called" at all — filename search
(`hooks/useSearch.ts`'s filename-match mode) and the sidebar file tree both work today by reading
plaintext paths straight off the server's response. Encrypting that metadata would require moving
all of that behind a client-side decrypt-the-index-first step, which is a real architecture and
UX cost, not a free win. Confirmed not worth it for this project.

## Scope (from `design.md`, the "Phase 6" line in §6)

> Notes become `<uuid>.tnk` blobs; an encrypted directory index under `VK_idx` holds names, parents and
> ordering; rename becomes an index edit with no file move; Padmé-style length padding replaces `plen`;
> `.recycle.json` and the audit log switch to record ids (note `fileRecycleName` currently embeds the
> original stem, so that leaks even if the JSON is encrypted). This is where the "files are the source
> of truth" premise is knowingly traded away, so it stays a separate, explicit decision.

## Why this is different from every other phase in this tracker

Every other phase here is "build the thing the design already committed to." Phase 6 is explicitly
the opposite: `design.md`'s Context section lists "staged metadata protection" as one of the four
settled product decisions — Phases 1–5 deliberately leave filenames, folder structure, sizes, and
mtimes visible to the server, and Phase 6 is what *would* close that remaining gap, but the plan
marks it "designed here, not built now" on purpose.

The reason it's a bigger decision than the others: it means notes stop being literal `.md` files on
disk with human-readable names (`getUserDataDir()`'s whole premise — see the root `CLAUDE.md`'s
Project Overview: "files are the source of truth"). That trades away a real, load-bearing project
property (a user can `ls`/`grep`/`git`/`vim`/`cp` their vault directly) for closing the last metadata
leak. That trade is worth making deliberately, with the user's explicit sign-off, not as a
side-effect of implementing "the next phase in the list."

## What's already leaking, concretely (per `design.md` §4's threat model)

A stolen disk or a curious server operator can see, even with every other phase fully built: note
paths and folder names, note and attachment sizes (ciphertext length reveals plaintext length
deterministically via the envelope's `plen` field), modification times, the audit log's action
history, and — a specific leak the plan calls out — `.recycle.json`'s on-disk recycled-file naming
scheme (`<stem>__<uuid>.md`) embeds the original filename stem regardless of whether the JSON index
itself is ever encrypted.

## Do not build this without a fresh, explicit ask

This has already been declined once — don't re-offer it just because a later phase finished, and
don't build it on a general instruction like "continue" or "finish everything." If the user wants
this reconsidered, that has to be a specific, new request.
