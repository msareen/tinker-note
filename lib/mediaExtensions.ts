/**
 * File-extension patterns for media and text links in markdown. Kept apart from `lib/markdown.ts`
 * (server-side rendering, which imports `node:crypto`) so the browser can import them: the editor
 * reaches them through `lib/editorMarkdown.ts`, and Vite's dev server cannot load `node:crypto`.
 */
export const IMAGE_EXTS = /\.(jpg|jpeg|png|gif|webp|svg)$/i
export const VIDEO_EXTS = /\.(mp4|webm|ogv|mov)$/i
export const AUDIO_EXTS = /\.(mp3|ogg|wav|m4a|aac|flac)$/i
export const TEXT_EXTS = /\.(txt|md|log|csv)$/i
