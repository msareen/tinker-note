'use client'

import { useEffect } from 'react'
import mermaid from 'mermaid'

export default function MermaidLoader() {
  useEffect(() => {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'dark',
      securityLevel: 'strict',
    })
    
    // Using run() instead of contentLoaded() for better control in v10+
    mermaid.run({
      querySelector: '.mermaid'
    }).catch(err => {
      console.error('Mermaid run failed:', err)
    })
  }, [])

  return null
}
