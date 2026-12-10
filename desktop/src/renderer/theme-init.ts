// The same pre-paint theme class the web shell sets inline. It is a module here because the
// app:// CSP does not allow inline scripts.
try {
  const t = localStorage.getItem('theme')
  const root = document.documentElement
  if (t === 'sepia' || t === 'high-contrast' || t === 'obsidian') root.classList.add(t)
  else if (t === 'dark' || ((!t || t === 'system') && window.matchMedia('(prefers-color-scheme: dark)').matches)) root.classList.add('dark')
} catch {
  /* storage unavailable: the default theme applies */
}
