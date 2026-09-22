import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import matter from 'gray-matter'
import { findShareAcrossVaults, readSharedFile } from '@/lib/shares'
import { markdownToHtml } from '@/lib/markdown'
import MermaidLoader from '@/components/MermaidLoader'

interface Props {
  params: Promise<{ token: string }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params
  if (!token || token.length > 100) return { title: 'Not found' }

  try {
    const found = await findShareAcrossVaults(token)
    if (!found) return { title: 'Not found' }

    const { entry, baseDir } = found
    // Read the declassified plaintext copy, never the live vault file — for
    // an encrypted vault the latter is ciphertext. See lib/shares.ts#createShare.
    const rawContent = await readSharedFile(baseDir, entry.filePath)
    if (rawContent === null) return { title: 'Not found' }
    const parsed = matter(rawContent)
    const title =
      (typeof parsed.data.title === 'string' && parsed.data.title) ||
      entry.title

    const description = parsed.content
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200)

    return {
      title,
      ...(description && { description }),
      openGraph: {
        title,
        ...(description && { description }),
        type: 'article',
      },
      twitter: {
        card: 'summary',
        title,
        ...(description && { description }),
      },
      robots: { index: false, follow: false },
    }
  } catch {
    return { title: 'Not found' }
  }
}

export default async function SharePage({ params }: Props) {
  const { token } = await params

  if (!token || token.length > 100) notFound()

  let html = ''
  let title = ''

  try {
    const found = await findShareAcrossVaults(token)
    if (!found) notFound()

    const { entry, baseDir } = found
    title = entry.title
    const rawContent = await readSharedFile(baseDir, entry.filePath)
    if (rawContent === null) notFound()
    const parsed = matter(rawContent)
    if (parsed.data.title) title = parsed.data.title as string
    html = await markdownToHtml(parsed.content)
  } catch {
    notFound()
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 py-10">
      <MermaidLoader key={token} />
      <div className="max-w-2xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">{title}</h1>
        <div
          className="prose prose-invert max-w-none"
          style={{ fontSize: 'var(--blog-font-size, 16px)' }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  )
}
