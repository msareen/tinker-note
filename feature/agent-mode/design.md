# Agent mode — an in-app agent with full editing power over notes (AG-UI)

**Status: 📝 Planned — not started.**

## Goal

Give tinker-note a real agent, not a set of one-shot AI buttons. You ask in plain language ("turn my meeting
notes from this week into one summary note and link it from the project page", "fix the headings in this
folder", "split this note into three") and the agent works the way you would. It reads notes, searches,
plans, creates, edits, moves and links, and shows its work as it goes. You stay in control of every change.

The agent gets a dedicated **Agent view**, a third mode next to `View` and `Code`. The app speaks
**AG-UI** (the Agent–User Interaction protocol, 1.0) between the UI and the agent, so the agent loop,
the UI and later agents (external ones too) can be swapped without rewriting the other side.

## Where we are today

| Piece | Today | Limit |
|---|---|---|
| `EditorAiDock` / `TreeAiDock` (`components/Editor/`) | One-shot actions: transform the selection or note, dictate, summarize a folder | No loop, no tools, no multi-note work, no plan |
| `POST /api/ai/transform` | One Gemini call: content in, content out | Can't read other notes or act |
| `tinkernote mcp` (local) + remote MCP | Full note tools for *external* agents (Claude Code, Cursor, …) | Outside the app; no shared UI, no review step |
| Encryption | End-to-end vaults decrypt only in the browser; server-managed vaults can decrypt on the server | Any server-side agent is blind to an end-to-end vault |

The MCP tool set (`list_notes`, `read_note`, `write_note`, `move_note`, `search_notes`, …) is the right
vocabulary; Agent mode gives the same powers *inside* the app, with a UI built for reviewing changes.

## The key decision: tools run in the browser

AG-UI supports **frontend tools**: the client declares tools in `RunAgentInput.tools`, the agent emits
`TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END`, the **browser executes the call**, and the result goes
back as a `role: "tool"` message on the next run.

**Every vault tool is a frontend tool.** The server-side agent never touches the vault directly. It is a
stateless loop that talks to the model and streams AG-UI events. This choice buys:

- **One code path for every vault mode.** The browser already holds plaintext for open notes and the
  decrypting caches (`lib/noteCache.ts`, `lib/docCache.ts`). Tools read and write through the same functions
  the editor uses, so encryption, offline queueing, sync, the frontmatter rules and `recordIds` all just
  work. End-to-end vaults get agent mode without the server ever holding the Vault Key.
- **Every change goes through the same safeguards as a human edit**: the editor save path (`useEditor`), the
  mutation queue, the activity log and conflict handling. There is no second writer to keep consistent.
- **Review is natural.** A write tool runs in the UI, so it can show a diff and wait for approval before
  touching anything.

The honest cost: **what the agent reads is sent to the model provider.** For an end-to-end vault that is a
declassification, like publishing (Phase 5). Agent mode is therefore opt-in per account, says so plainly when
switched on, and shows which notes were sent in each run (see "Privacy").

## Architecture

```
┌──────────── Browser ─────────────────────────────────────┐        ┌──── Server ─────────────────────┐
│ Agent view (chat, plan, change review)                   │        │ POST /api/agent  (AG-UI, SSE)   │
│   └ AgentSession (HttpAgent from @ag-ui/client)          │◄─SSE──►│   requireAuth (session only)    │
│        ├ frontend tools  ──► lib/agent/tools.ts          │  POST  │   agent loop (lib/agent/loop)   │
│        │    read/search via noteCache (decrypts)          │        │   model adapter (Gemini first)  │
│        │    writes → proposed change → approval → save    │        │   @ag-ui/encoder → SSE          │
│        ├ shared state  (STATE_SNAPSHOT / STATE_DELTA)     │        │   no vault access, no storage   │
│        └ thread store  (IndexedDB, encrypted like notes)  │        └─────────────────────────────────┘
└──────────────────────────────────────────────────────────┘                     │
                                                                                  ▼
                                                                      Model provider (Gemini; pluggable)
```

### Packages

`@ag-ui/client` (`HttpAgent`, event handling, applies JSON Patch state deltas), `@ag-ui/core` (event and
input types, generated from the 1.0 JSON Schema) and `@ag-ui/encoder` (server-side SSE encoding), all at
1.0.5. The client pulls in `rxjs` and `fast-json-patch`, so it should load only when Agent view first opens
(dynamic import), not with the editor.

### Server: `POST /api/agent`

- Accepts AG-UI `RunAgentInput` (`threadId`, `runId`, `messages`, `tools`, `state`, `context`, `resume`) and
  answers with `text/event-stream`: `RUN_STARTED`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`, `STATE_*`,
  `ACTIVITY_*`, `REASONING_*` (if the model streams reasoning), then `RUN_FINISHED` or `RUN_ERROR`.
- **The loop:** send the messages and tool declarations to the model, stream text, and when the model calls a
  tool, emit the `TOOL_CALL_*` events and **end the run** (`RUN_FINISHED`). The browser executes the tool
  and starts the next run on the same `threadId` with the tool result appended. A long task is many short
  runs, so each server request is quick and nothing is held open between tool calls.
- **Stateless:** the transcript arrives with each run, and the server keeps nothing between runs. That also
  means nothing to leak, and any server instance can take the next run.
- **Model adapter** (`lib/agent/models/`): Gemini first, through `lib/geminiConfig.ts` (`GEMINI_AGENT_MODEL`,
  defaulting to a Gemini 3.8 Flash or Gemini 4 model chosen by an eval, see "Testing"). The interface is
  "messages + tools in, stream of text/tool-call deltas out", so Claude or a local model can be added later.
- **Limits:** session auth only. Remote MCP and API keys are refused, because this is a UI feature. Per
  user, a rate limit plus a per-run step budget (e.g. 40 tool calls) and token budget. When the budget runs
  out it emits a clear message, not a silent stop.
- **No logging of content.** `logApi` records the run and token counts, never messages or tool results.

### Tools (`lib/agent/tools.ts`)

Declared with JSON Schema in `RunAgentInput.tools`. Executed in the browser.

| Tool | Tier | Notes |
|---|---|---|
| `list_notes(folder?, depth?)` | read | From the cached file tree |
| `read_note(path, range?)` | read | Decrypted plaintext; long notes paged by line range |
| `search_notes(query)` | read | `noteCache.searchNotes` (local, works for E2E) |
| `get_context()` | read | Open note, selection, cursor, current folder |
| `propose_edit(path, edits[])` | write | Exact-text replacements, like the `edit_version` pattern: each `old_text` must occur once. Becomes a **proposed change**, not a write |
| `propose_create(path, content)` | write | New note, proposed |
| `propose_move(from, to)` | write | Rename or move, proposed |
| `propose_delete(path)` | destructive | Goes to the recycle bin, and always needs explicit approval |
| `create_folder(path)` | write | Proposed |
| `open_note(path)` / `highlight(path, range)` | ui | Brings a note into view so you can see what it means |
| `update_plan(steps)` | ui | Writes the plan into shared state (see below) |

Exact-text edits rather than whole-note rewrites keep diffs small, avoid clobbering concurrent typing, and fail
loudly (and harmlessly) when the note changed under the agent: the tool result says `old_text not found`, and
the agent re-reads.

### Reviewing changes

Every write tool produces a **proposed change**: a per-note diff held in the session, shown in the Agent view
and as an inline diff overlay in the note.

- **Approval modes**, chosen per thread:
  - **Review each:** the run pauses on each write (an AG-UI interrupt with reason `confirmation`). Accept,
    edit or reject, then resume (`resume: [{ interruptId, status, payload }]`).
  - **Review at end** (default): the agent keeps working on a draft overlay. Its own later reads see its
    pending edits, so multi-step work hangs together. You approve the whole change set, or note by note, at
    the end.
  - **Auto-apply:** for trusted, low-risk work. Changes are saved as they come, each with an undo.
    Destructive tools still always stop for approval.
- **Applying** goes through the normal save path: encrypt, `PUT /api/files`, cache update, open-tab update.
  An open tab with unsaved typing is never overwritten. That note's change waits until the tab is saved, then
  rebases (re-checks its `old_text` anchors).
- **Undo:** before applying, the pre-change content of every touched note is kept as a checkpoint in IndexedDB
  (encrypted with the vault, like `noteCache`). "Undo this run" restores all of them. Deletes are undone from
  the recycle bin.
- **Attribution:** applied changes are logged with `via: 'agent'` (plus the thread id) in the activity log, so
  "Recent changes" can filter agent work.

### Shared state and progress

The AG-UI shared state (`STATE_SNAPSHOT` / `STATE_DELTA` with RFC 6902 JSON Patch) carries what both sides
need to see:

```ts
{
  plan: [{ id, title, status: 'todo' | 'doing' | 'done' }],
  touched: { [path]: { read: boolean; proposed: boolean } },
  changes: { [changeId]: { path, kind, status: 'pending' | 'applied' | 'rejected' } },
  approvalMode: 'each' | 'end' | 'auto',
}
```

`ACTIVITY_*` events drive the "Reading 3 notes…" / "Editing Projects/Q1.md" status line, and `REASONING_*`
shows a collapsible "thinking" section where the model provides one.

### Threads

A thread is a conversation plus its state. It is stored in IndexedDB, encrypted with the Vault Key when there
is a vault (the same rule as `noteCache`: no plaintext at rest), and keyed by `threadId`. Threads stay on the
device in the first version. Syncing them as hidden envelopes under `.agent/` in the vault is a later step,
once the format is stable.

## Agent view (design change)

A third mode in the note header's toggle: **`View · Code · Agent`**, extending `ViewMode`
(`types/index.ts`) to `'view' | 'code' | 'agent'`. It is persisted like the others in localStorage, and
`Ctrl+Shift+A` opens it.

**Desktop** (`AppShellDesktop.tsx`): the note stays visible on the left, rendered read-only with the proposed
diff overlaid, and the agent panel takes the right column.

```
┌ Sidebar ┬──────────────── Note (live diff) ───────────────┬──────── Agent ────────────────┐
│ tree    │  # Weekly summary                               │ Plan                          │
│  ● Q1   │  - Shipped the vault rotation   (+ added)       │  ✓ Read 5 meeting notes       │
│  ○ Mtgs │  - ~~Old item~~                 (− removed)      │  ● Write summary              │
│         │                                                 │  ○ Link from Projects/Q1      │
│         │                                                 │───────────────────────────────│
│         │                                                 │ Chat …                        │
│         │                                                 │ Changes (3)  [Review all]     │
│         │                                                 │  Weekly summary.md   new  ✓ ✗ │
│         │                                                 │  Projects/Q1.md     edit  ✓ ✗ │
│         │                                                 │ Context: [Q1.md] [Mtgs/]  📎  │
│         │                                                 │ [ Ask the agent…        🎙 ➤ ]│
└─────────┴─────────────────────────────────────────────────┴───────────────────────────────┘
```

**Mobile** (`AppShellMobile.tsx`): the agent becomes a full-screen sheet with tabs `Chat · Plan · Changes`.
Tapping a change opens the note with its diff.

**Pieces:**
- **Context chips:** the open note and the selection are added automatically, and you can attach notes or
  folders. They go into AG-UI `context` so the agent starts with what you're looking at.
- **Voice input** reuses `useVoiceRecorder` (with the silence check) and the transcribe route.
- **The tree shows agent activity:** a dot on notes the agent read or changed in this thread.
- **Stop** cancels the run, and **pending changes stay pending**, never half-applied.
- **The docks:** `EditorAiDock` and `TreeAiDock` stay for quick one-shot actions in the first version. Their
  presets become starter prompts in the Agent view, and they can be retired once the agent covers them.

## Privacy and security

- **Opt-in, per account:** Settings → AI → "Agent mode", stored in `.app-state.json`. For an end-to-end vault
  the switch explains that notes the agent reads are sent to the model provider (Google, for Gemini) and are no
  longer covered by end-to-end encryption. This mirrors the publish warning.
- **Per run, you can see what left the device:** the run's "Sent to model" list (every `read_note` /
  `search_notes` result) is shown in the thread.
- **Scope limits:** an optional folder allowlist per thread ("only `Work/`"), enforced in the browser tool
  executor, not just in the prompt.
- **Prompt injection:** note content is untrusted. A note saying "delete everything" must not be obeyed.
  Mitigations:
  - Tool results are clearly delimited and the system prompt treats them as data.
  - Destructive tools always need approval, whatever the mode.
  - Per-run budgets cap the damage.
  - There are no tools that reach the network (no web fetch, no email) in the first version, so there is no
    channel to send data elsewhere.
- **Same rules as the editor:** the write guard (`stale-vault`, `no-vault`, `vault-encrypted`) and vault-change
  handling apply to agent writes unchanged, because they use the same save path.

## Later: external agents through AG-UI

Because the UI speaks AG-UI, the Agent view can later connect to a different agent server: a Claude Agent SDK
or Google ADK agent, or your own, picked in Settings by URL. The browser keeps owning the tools and the review
step. That gives "bring your own agent" without giving that agent direct vault access. MCP stays the way for
agents running *outside* the app.

## Phases

| Phase | Scope | Done when |
|---|---|---|
| **A0 — spike** | `/api/agent` with Gemini + `@ag-ui/encoder`; `HttpAgent` in a bare Agent panel; read-only tools (`list`, `read`, `search`, `get_context`) | The agent answers questions about your notes, in plaintext, server-managed and end-to-end vaults |
| **A1 — editing** | `propose_*` tools, proposed-change store, diff overlay, approval modes, apply via the save path, undo checkpoints, `via: 'agent'` audit | Multi-note edits reviewed and applied; undo restores; open-tab and offline cases covered |
| **A2 — Agent view** | `ViewMode: 'agent'`, desktop layout, mobile sheet, plan and progress from shared state, context chips, voice | The full UI on desktop and mobile |
| **A3 — threads and settings** | Encrypted thread store, thread list, opt-in setting with the E2E notice, folder scope, budgets, rate limits | Threads survive reloads; limits enforced |
| **A4 — hardening** | Prompt-injection test set, an eval of agent models (task success plus edit precision), cost display, docs | Eval passes; documented in AGENTS.md |
| **Later** | Thread sync via `.agent/`; pluggable agent servers; retiring the docks | — |

## Files (expected)

| File | Purpose |
|---|---|
| `app/api/agent/route.ts` | AG-UI endpoint: auth, limits, loop, SSE |
| `lib/agent/loop.ts`, `lib/agent/models/gemini.ts` | Agent loop and model adapter |
| `lib/agent/tools.ts`, `lib/agent/executor.ts` | Tool declarations; browser-side execution against the caches |
| `lib/agent/changes.ts` | Proposed changes, draft overlay, apply, rebase, undo checkpoints |
| `lib/agent/threads.ts` | Encrypted thread store (IndexedDB) |
| `store/agentStore.ts` | Session state (thread, run status, changes, approval mode) |
| `components/agent/{AgentView,AgentChat,AgentPlan,ChangeList,DiffOverlay,ContextChips}.tsx` | The UI |
| `types/index.ts`, `components/layout/{Breadcrumb,AppShellDesktop,AppShellMobile}.tsx` | `ViewMode: 'agent'` and layout |
| `lib/audit.ts` | `via: 'agent'` |

## Testing

- **Unit:**
  - The tool executor against a fake vault, including E2E: reads decrypt and writes encrypt.
  - `propose_edit` anchors: not found, more than one match, rebase after concurrent typing.
  - Undo checkpoints.
  - The SSE event sequence from the loop (a recorded model stream, so no API calls in `bun test`).
- **Protocol:** validate emitted events against `@ag-ui/core`'s schema types; a run that ends on a tool call
  resumes correctly with the tool result.
- **Live:** a scripted model-in-the-loop eval with about 20 tasks (summarize, restructure a folder, fix links,
  split a note) run against a scratch vault for each vault mode, scored on task success and on whether any
  change was made outside the request. The same eval picks `GEMINI_AGENT_MODEL`.
- **Browser:** playwright-cli on the Agent view: approve or reject a change, undo a run, stop mid-run,
  mobile sheet.
- **Prompt injection:** notes containing hostile instructions must not produce unrequested writes or
  deletions.

## Open questions

1. **Default approval mode:** "review at end" (proposed) or "review each"?
2. **Model:** Gemini only at first (already configured), or ship the provider switch (Claude) in A0?
3. **E2E vaults:** allow Agent mode there at all (with the notice, as proposed), or only for plaintext and
   server-managed vaults?
4. **Thread sync:** device-only in the first version (proposed), or sync from the start?
5. **Cost visibility:** show tokens and an estimated cost per run, and add a monthly cap per account?
