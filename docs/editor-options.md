# Full WYSIWYG Editor Options

All toolbar features added to `WysiwygPane` based on the TipTap Simple Editor template.

## Toolbar Sections

### History
| Button | Action | Shortcut |
|--------|--------|----------|
| Undo | Undo last change | Ctrl+Z |
| Redo | Redo last change | Ctrl+Y |

### Heading
Dropdown showing current block type. Options:
- Paragraph (default)
- Heading 1 – H4

### Text Marks
| Button | Action | Shortcut |
|--------|--------|----------|
| Bold | Toggle bold | Ctrl+B |
| Italic | Toggle italic | Ctrl+I |
| Underline | Toggle underline | Ctrl+U |
| Strikethrough | Toggle strikethrough | — |

### Color
| Button | Action |
|--------|--------|
| Text Color (palette icon) | Popover with 10 preset colors + remove |
| Highlight (marker icon) | Popover with 8 highlight colors + remove |

Both support multi-color; selecting a new color replaces the current one.

### Text Alignment
| Button | Alignment |
|--------|-----------|
| Align Left | Left (default) |
| Align Center | Center |
| Align Right | Right |
| Justify | Full justify |

Applies to paragraphs and headings.

### Lists
| Button | List type |
|--------|-----------|
| Bullet list | Unordered list |
| Numbered list | Ordered list |
| Task list | Checkbox list (interactive in view mode) |

### Block Elements
| Button | Action |
|--------|--------|
| Blockquote | Toggle blockquote block |
| Inline code | Toggle `code` mark |
| Code block | Toggle fenced code block (Mermaid-aware) |
| Horizontal rule | Insert `---` divider |

### Insert
| Button | Action |
|--------|--------|
| Link | Popover with URL input; sets `target="_blank"`. Empty URL removes the link. |
| Image / Media | File picker — uploads file(s) then inserts inline: `<img>` for images, `<audio>` for audio, `<video>` for video. Uses the existing `useMediaUpload` hook and `media://` URL scheme. |

## Image-specific Features (not in toolbar)

These are part of the ResizableImage NodeView and remain active regardless of toolbar:

| Feature | How |
|---------|-----|
| Drag-to-resize | Drag the dot handle (bottom-right of image on hover) |
| Pinch-to-zoom | Two-finger pinch on mobile |
| Size presets | Right-click (desktop) or long-press (mobile) → context menu: Small (200px) / Medium (500px) / Large (800px) |
| Floating "+" button | Appears on empty paragraphs — click to upload media at cursor |

## Sidebar / File Tree Interactions

| Gesture | Platform | Action |
|---------|----------|--------|
| Click + drag (5px movement) | Desktop | Drag file or folder to reorder or move |
| Long-press (600ms) + drag | Mobile | Drag file or folder to reorder or move |
| Right-click | Desktop | Open context menu (rename, delete, new file/folder) |
| Long-press (600ms) | Mobile | Open context menu |

Drop targets: folder nodes (highlighted blue on hover) and gap slots between items for reordering within the same folder.

## Extensions Added

| Package | Purpose |
|---------|---------|
| `@tiptap/extension-underline` | Underline mark |
| `@tiptap/extension-text-align` | Paragraph/heading alignment |
| `@tiptap/extension-highlight` | Multi-color text highlighting |
| `@tiptap/extension-text-style` | Required peer for Color |
| `@tiptap/extension-color` | Text color mark |
| `@tiptap/extension-link` | Hyperlink mark with popover UI |

## Key Files

| File | Role |
|------|------|
| `components/Editor/WysiwygToolbar.tsx` | Full toolbar component (all buttons, popovers) |
| `components/Editor/WysiwygPane.tsx` | Editor host — registers extensions, mounts toolbar |
| `lib/imageSizePresets.ts` | `ImageSizePreset` enum (small/medium/large px values) |
| `hooks/useMediaUpload.ts` | Upload hook used by toolbar image button and floating "+" |
