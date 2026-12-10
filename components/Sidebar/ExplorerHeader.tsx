'use client'

import { getHost } from '@/src/host'

/** The host's row above the file explorer's toolbar (the open folder, on desktop); nothing on the web. */
export default function ExplorerHeader() {
  const render = getHost().explorerHeader
  if (!render) return null
  return <div className="flex items-center min-w-0 px-2 pt-1.5 pb-1">{render()}</div>
}
