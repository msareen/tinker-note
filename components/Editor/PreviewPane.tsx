'use client'

import { useState, useEffect } from 'react'

interface Props {
  content: string
}

export default function PreviewPane({ content }: Props) {
  const [html, setHtml] = useState('')

  useEffect(() => {
    if (!content.trim()) {
      setHtml('')
      return
    }
    // Call server to render markdown (avoids bundling remark on client)
    fetch('/api/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    })
      .then((r) => r.json())
      .then((data) => setHtml(data.html ?? ''))
      .catch(() => setHtml('<p>Preview unavailable</p>'))
  }, [content])

  return (
    <div
      className="prose h-full overflow-auto px-6 py-4 max-w-none"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
