# Phase 7 — Sharing between users

**Status: 🛑 Not building — explicit decision, confirmed by the user.**
**Does not exist today.** User-to-user sharing has no implementation of any kind. Only Phase 5's
link sharing exists, and it is a fundamentally different thing — see below.

**Do not confuse this with "share links," which are built (Phase 5).** A share link is a public,
unauthenticated URL that serves a plaintext, non-end-to-end-encrypted copy of a note to anyone who
has the link — no recipient identity involved. This phase would instead let Alice share a note
with one specific other tinker-note account (Bob) while the note **stays encrypted end-to-end**
for everyone except Bob — Bob's browser fetches and decrypts the still-encrypted envelope with his
own identity key; the server and everyone else never sees plaintext. The identity keypair this
would need already exists (`lib/crypto/keyring.ts#createVault`, since Phase 1), unused for
anything today.

## Do not build this without a fresh, explicit ask

Same bar as Phase 6: don't re-offer this on a general "continue"/"finish everything" instruction.
If reconsidered later, that needs a specific, new request.

## Scope (from `design.md`, §3k and the "Phase 7" line in §6)

> Identity keypairs are already created in Phase 1; this phase adds `GET /api/identity`, `/api/grants`,
> fingerprint verification UI, grant-scoped cross-vault reads, and single-note sharing only.

Full design context: §3k (the full share flow diagram, fingerprint-verification rationale, why
folder sharing is deliberately out of scope for v1) in `design.md`.

## What already exists, from Phase 1

Every vault already generates an X25519 identity keypair at creation
(`lib/crypto/keyring.ts#createVault` — `identity.x25519Pub` published in `.vault.json`,
`identity.wrappedPriv` AES-GCM-wrapped under `VK_idn`). This phase is the first thing that actually
*uses* that identity for its intended purpose (the wrap format also supports Phase 3/4's device
wraps, but sharing between two different users' vaults is the reason the identity keypair exists at
all).

## What needs to happen

- **`GET /api/identity?email=`** — returns a user's X25519 public key + a short fingerprint derived
  from it, for out-of-band comparison.
- **Fingerprint verification UI is not optional**, per the design: without it, a malicious server
  could substitute its own public key for the recipient's and read everything shared to them. This
  is the one genuinely irreducible key-distribution problem in the whole design — there's no
  cryptographic fix, only showing both users a short fingerprint to compare through some other
  channel.
- **`POST /api/grants` / `GET /api/grants`** — Alice unwraps a note's Record Key with her `VK_wrap`,
  re-wraps it via `X25519-ECDH(ephemeral, bob_pub) → HKDF → AES-GCM(RK)`, and posts the grant. Bob
  fetches his grants, unwraps with his identity private key, then does a **new kind of read** — a
  cross-vault fetch of Alice's envelope, scoped to exactly the granted record, which doesn't exist
  as a concept anywhere in the API today (every other route resolves a path within the caller's own
  `getUserDataDir()`).
- **Revocation is "stop future access," never "unsee."** Deleting a grant prevents new fetches; the
  design is explicit that the UI must say this plainly rather than imply revocation un-shares
  something the recipient may have already cached.
- **Single-note grants only** — folder sharing needs a Folder Key layer (wrapped to the recipient,
  with member Record Keys also wrapped under it) that the design deliberately defers, calling out
  that "the key graph for folders with moves in and out of them is where these designs usually go
  wrong." Don't build folder sharing as part of this phase.

## Why this can run independently of Phases 3–5

Unlike Phase 4 (which extends Phase 3's device-wrap format) or Phase 5 (which Phase 1's enrollment
wizard has an ordering dependency on), Phase 7 only depends on Phase 1's identity keypair, which
already exists. It could in principle be built before Phase 3/4/5 finish, though this tracker's
phases have so far been worked sequentially to avoid parallel edits to shared files
(`lib/crypto/keyring.ts` in particular has been touched by every phase so far).
