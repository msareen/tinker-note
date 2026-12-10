/**
 * Browser globals some dependencies still assume. webpack used to inject a
 * `Buffer` polyfill automatically; Vite deliberately does not, so supply it
 * once, before anything runs. `gray-matter` (frontmatter parsing in the editor
 * and breadcrumb) needs it: without it every frontmatter block fails to parse
 * and shows up as ordinary text in the note.
 *
 * The trailing slash makes the bundler resolve the npm package instead of the
 * Node builtin of the same name.
 */
import { Buffer } from 'buffer/'

const g = globalThis as unknown as { Buffer?: unknown }
if (!g.Buffer) g.Buffer = Buffer
