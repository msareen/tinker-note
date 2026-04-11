# TipTap v2 → v3 Upgrade Plan

**Target version:** 3.22.3 (latest stable as of April 2025)  
**Current version:** 2.27.2

---

## Packages to Update

### `package.json` changes

| Package | Current | Target |
|---|---|---|
| `@tiptap/react` | `^2` | `^3` |
| `@tiptap/starter-kit` | `^2` | `^3` |
| `@tiptap/pm` | `^2` | `^3` |
| `@tiptap/extension-task-item` | `^2.27.2` | `^3` |
| `@tiptap/extension-task-list` | `^2.27.2` | `^3` |
| `@tiptap/extension-image` | `2.27.2` | `^3` |
| `tiptap-markdown` | `^0.8` | **REPLACE** with `@tiptap/markdown` (official v3 package) |

The community `tiptap-markdown` package has known type-definition incompatibilities with TipTap v3. The official `@tiptap/markdown` package was introduced in v3.7.0 and is now the recommended choice.

Install command:
```bash
bun add @tiptap/react@^3 @tiptap/starter-kit@^3 @tiptap/pm@^3 \
        @tiptap/extension-task-item@^3 @tiptap/extension-task-list@^3 \
        @tiptap/extension-image@^3 @tiptap/markdown
bun remove tiptap-markdown
```

---

## File-by-File Changes

### 1. `components/Editor/WysiwygPane.tsx`

#### A. Import — replace `tiptap-markdown` with `@tiptap/markdown`
```diff
- import { Markdown } from 'tiptap-markdown'
+ import { Markdown } from '@tiptap/markdown'
```

#### B. StarterKit — rename `history` key to `undoRedo` (breaking rename in v3)
StarterKit currently only disables `codeBlock`, not `history`, so this rename only matters if `history` is ever disabled. Document it now as a gotcha:
```diff
- StarterKit.configure({ codeBlock: false })
+ StarterKit.configure({ codeBlock: false })   // no change needed unless disabling history:
  // If you ever need to disable history:
- // StarterKit.configure({ history: false })
+ // StarterKit.configure({ undoRedo: false })
```

#### C. `shouldRerenderOnTransaction` — default changed to `false` in v3

In v2, the editor re-rendered on every transaction. In v3 this is **disabled by default** to improve performance. The current `WysiwygPane` doesn't use `isActive()` checks in JSX, so no immediate breakage — but be aware that toolbar/menu components relying on active-state styling must opt back in:
```ts
const editor = useEditor({
  // ... existing config ...
  shouldRerenderOnTransaction: true,  // add only if active-state UI is needed
})
```

#### D. `tiptap-markdown` custom extension storage API — **requires investigation**

The community `tiptap-markdown` uses an `addStorage().markdown.serialize / parse` convention for custom nodes. It is unclear whether `@tiptap/markdown` uses the same convention or a different API for registering custom node serializers/parsers. Before migrating, verify the official docs or source for `@tiptap/markdown` on how to register custom serializers.

**This directly affects `AudioBlock.tsx`** (see section 3 below).

---

### 2. `components/Editor/MermaidCodeBlock.tsx`

#### A. `@tiptap/extension-code-block` — update version only
`CodeBlock` is used via `.extend()`. No API changes in v3 — just bump the package version. It is pulled transitively through `StarterKit` but also imported directly, so ensure the standalone package is at v3:
```bash
bun add @tiptap/extension-code-block@^3
```

#### B. `getPos()` can now return `undefined` in v3

**Already handled.** The existing code at line 20 already guards:
```ts
if (typeof getPos !== 'function') { setIsFocused(false); return }
const pos = getPos()
if (pos == null || pos < 0) { setIsFocused(false); return }
```
And at line 74:
```ts
if (typeof getPos !== 'function') return
editor.chain().focus().setTextSelection(getPos() + 1).run()
```
The second call passes `getPos() + 1` without a null check — after upgrading, TypeScript will flag this. Fix:
```diff
- editor.chain().focus().setTextSelection(getPos() + 1).run()
+ const pos = getPos()
+ if (pos == null) return
+ editor.chain().focus().setTextSelection(pos + 1).run()
```

#### C. `NodeViewProps` — type import location unchanged
`NodeViewProps` is still exported from `@tiptap/react` in v3. No change needed.

---

### 3. `components/Editor/AudioBlock.tsx`

#### A. `addStorage().markdown` — verify API compatibility with `@tiptap/markdown`

This is the **highest-risk change** in the upgrade. `AudioBlock` uses the `tiptap-markdown` convention:
```ts
addStorage() {
  return {
    markdown: {
      serialize(state, node) { ... },
      parse: {},
    },
  }
}
```

The official `@tiptap/markdown` package may use a different mechanism (e.g., `addOptions` or a separate `MarkdownNode` mixin) for registering custom serializers. Steps to resolve:

1. Read `@tiptap/markdown` source or docs for the custom-extension serialization API.
2. If the API is different, rewrite `AudioBlock` serialization to match the new convention.
3. If `@tiptap/markdown` supports the same `addStorage().markdown` pattern as `tiptap-markdown`, no change is needed.

**Fallback option:** Keep `tiptap-markdown@latest` (the package author has indicated v3 compatibility work is ongoing) and accept any TypeScript rough edges — but this is not recommended long-term.

---

## New v3 Capabilities Worth Using (Optional)

### ResizableNodeView for images
`ResizableNodeView` is now exported from `@tiptap/react`. It enables drag-to-resize on image nodes. Could replace the current plain `Image` extension with a custom node view that persists `width`/`height` attributes:
```ts
import { ResizableNodeView } from '@tiptap/react'
// Use with onResize (live update) and onCommit (persist) callbacks
```

### Improved TypeScript storage typing
Extension storage can now be typed globally via module augmentation, eliminating `any` casts in `AudioBlock.tsx`:
```ts
declare module '@tiptap/core' {
  interface ExtensionStorage {
    audioBlock: { /* ... */ }
  }
}
```

---

## Breaking Change Summary

| # | Change | Severity | Files Affected |
|---|---|---|---|
| 1 | Replace `tiptap-markdown` → `@tiptap/markdown` import | **High** | `WysiwygPane.tsx` |
| 2 | Verify/rewrite `addStorage().markdown` serializer API | **High** | `AudioBlock.tsx` |
| 3 | Add null check for `getPos()` return value | **Medium** | `MermaidCodeBlock.tsx:74` |
| 4 | `shouldRerenderOnTransaction` now defaults to `false` | **Low** (no current active-state UI) | `WysiwygPane.tsx` |
| 5 | StarterKit `history` → `undoRedo` rename | **Low** (currently not used) | `WysiwygPane.tsx` |
| 6 | Update 7 packages in `package.json` | Infra | `package.json` |

---

## Recommended Upgrade Order

1. Update all `@tiptap/*` packages in `package.json`.
2. Fix the `getPos()` null-check in `MermaidCodeBlock.tsx` (TypeScript will catch this).
3. Swap the `tiptap-markdown` import to `@tiptap/markdown` in `WysiwygPane.tsx`.
4. Investigate and resolve `AudioBlock.tsx` serializer API compatibility — this is the hardest part.
5. Run `bun run build` and fix any remaining TypeScript errors.
6. Smoke test in browser: open a note, confirm images render, confirm audio renders, confirm mermaid diagrams render, confirm round-trip save preserves `media://` refs.

---

## References

- [TipTap 3.0 stable announcement](https://tiptap.dev/blog/release-notes/tiptap-3-0-is-stable)
- [Official v2 → v3 migration guide](https://tiptap.dev/docs/editor/migration-guides/migrate-from-2x-to-3x)
- [Official `@tiptap/markdown` docs](https://tiptap.dev/docs/editor/markdown)
- [ResizableNodeView API](https://tiptap.dev/docs/editor/api/resizable-nodeviews)
- [Liveblocks migration guide (practical examples)](https://liveblocks.io/docs/guides/migrating-from-tiptap-2-to-3)
