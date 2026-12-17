import { parseFrontmatter } from '@/lib/frontmatter'
import { mediaUrl as canonicalMediaUrl } from '@/lib/backend/mediaUrl'
import { IMAGE_EXTS, AUDIO_EXTS, VIDEO_EXTS, TEXT_EXTS } from '@/lib/mediaExtensions'
import { ImageSizePreset } from '@/lib/imageSizePresets'

export function extractRawFrontmatter(raw: string): string {
  if (!raw.startsWith('---')) return ''
  const end = raw.indexOf('\n---', 3)
  if (end === -1) return ''
  return raw.slice(0, end + 4) + '\n'
}

export function parseContent(raw: string) {
  try {
    const parsed = parseFrontmatter(raw)
    return { data: parsed.data, body: parsed.content.replace(/^\n/, '') }
  } catch {
    return { data: {}, body: raw }
  }
}

export function normalizeNewlines(s: string) {
  return s.trim().replace(/\n{3,}/g, '\n\n')
}

/**
 * Before passing markdown to TipTap, resolve `media://` refs to real API URLs.
 * For images with a stored width (|w:NNN) or legacy size preset (|small/medium/large),
 * emit an <img> HTML tag so TipTap's Image node picks up the width attribute.
 */
export function resolveMediaRefs(md: string): string {
  return md.replace(
    /(!|)\[([^\]]*)\]\(media:\/\/([^)]+)\)/g,
    (match, isImg, label, f) => {
      const isActuallyImage = IMAGE_EXTS.test(f)
      const url = canonicalMediaUrl(f)

      if (isActuallyImage) {
        const parts = label.split('|')
        const cleanAlt = parts[0]
        const sizePart = parts[1]

        let width: number | null = null
        if (sizePart) {
          if (sizePart.startsWith('w:')) {
            width = parseInt(sizePart.slice(2), 10) || null
          } else {
            width = ImageSizePreset[sizePart.toLowerCase() as keyof typeof ImageSizePreset] ?? null
          }
        }

        if (width) {
          return `<img src="${url}" alt="${cleanAlt}" width="${width}" style="max-width:100%;height:auto;display:block;margin:1em 0">`
        }
        return `![${cleanAlt}](${url})`
      }
      if (AUDIO_EXTS.test(f)) {
        return `<audio controls src="${url}" data-title="${label}" preload="metadata" style="width:100%;max-width:600px;display:block;margin:0.5rem 0"></audio>`
      }
      if (VIDEO_EXTS.test(f)) {
        return `<video controls src="${url}" data-title="${label}" preload="metadata" style="width:100%;max-width:600px;display:block;margin:0.5rem 0"></video>`
      }
      if (TEXT_EXTS.test(f)) {
        return label.split('|')[0] || f
      }
      return `[${label}](${url})`
    }
  )
}

/**
 * Before writing back to the store, convert API URLs back to `media://` refs.
 */
export function restoreMediaRefs(md: string): string {
  return md
    .replace(
      /!\[([^\]]*)\]\(\/api\/media\?path=([^)]+)\)/g,
      (_, altAndSize, f) => `![${altAndSize}](media://${decodeURIComponent(f)})`
    )
    .replace(
      /\[([^\]]*)\]\(\/api\/media\?path=([^)]+)\)/g,
      (_, t, f) => `[${t}](media://${decodeURIComponent(f)})`
    )
}
