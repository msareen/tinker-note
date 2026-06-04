'use client'

import { useState, useEffect } from 'react'
import AppShellDesktop from '@/components/layout/AppShellDesktop'
import AppShellMobile from '@/components/layout/AppShellMobile'

export default function AppShell() {
  const [isLg, setIsLg] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1024
  )

  useEffect(() => {
    const check = () => setIsLg(window.innerWidth >= 1024)
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [])

  return isLg ? <AppShellDesktop /> : <AppShellMobile />
}
