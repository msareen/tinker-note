import slugify from 'slugify'

export function getFilenameFromContent(content: string): string {
  const firstLine = content.split('\n').find(l => l.trim()) ?? ''
  const cleanLine = firstLine.replace(/^#+\s*/, '').trim()
  if (!cleanLine) return 'untitled'

  const words = cleanLine.split(/\s+/).filter(Boolean).slice(0, 5).join(' ')
  const slug = slugify(words, { lower: true, strict: true }).substring(0, 40)
  return slug || 'untitled'
}
