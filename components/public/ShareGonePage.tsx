/**
 * What a share link shows once it no longer leads anywhere: the note was deleted, or its owner
 * stopped sharing it. The two can't be told apart (a revoked link leaves nothing behind), and
 * saying which would tell a stranger more about someone's vault than they need.
 */
export default function ShareGonePage() {
  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 flex items-center justify-center">
      <div className="max-w-md text-center flex flex-col items-center gap-3" data-testid="share-gone">
        <svg aria-hidden width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--icon-muted)]">
          <path d="M9 17H7A5 5 0 0 1 7 7" />
          <path d="M15 7h2a5 5 0 0 1 4 8" />
          <line x1="8" x2="12" y1="12" y2="12" />
          <line x1="2" x2="22" y1="2" y2="22" />
        </svg>
        <h1 className="text-xl font-semibold">This note is no longer available</h1>
        <p className="text-sm text-[var(--icon)] leading-relaxed">
          It was deleted, or its owner stopped sharing it. If you still need it, ask the person who sent you the link for a new one.
        </p>
      </div>
    </div>
  )
}
