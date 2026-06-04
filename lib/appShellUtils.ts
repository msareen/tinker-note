import slugify from 'slugify'

export function getFilenameFromContent(content: string): string {
  // Skip YAML frontmatter block if present (--- ... ---)
  let body = content
  if (/^---\s*\n/.test(body)) {
    const end = body.indexOf('\n---', 4)
    if (end !== -1) body = body.slice(end + 4)
  }

  const firstLine = body.split('\n').find(l => l.trim() && l.trim() !== '---') ?? ''
  const cleanLine = firstLine.replace(/^#+\s*/, '').trim()
  if (!cleanLine) return 'untitled'

  const words = cleanLine.split(/\s+/).filter(Boolean).slice(0, 5).join(' ')
  const slug = slugify(words, { lower: true, strict: true }).substring(0, 40)
  return slug || 'untitled'
}
