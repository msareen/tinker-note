/**
 * What a share link is made from, for a note's plaintext. The implementation is in
 * `connected-lib/src/shareContent.ts`, shared with the CLI and MCP server, so every
 * way of sharing (the note menu, the Todo board, the re-share after each save,
 * `tinkernote share`, `share_note`) makes the same public copy.
 */
export { shareableContent } from '@/connected-lib/src/shareContent'
