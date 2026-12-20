/**
 * `name.pdf`, whatever the page sent: the last path segment only, no characters
 * a file system refuses, no other extension. Split by hand rather than with
 * `path.basename`, which on Windows reads `a:b` as a drive.
 */
export function safePdfName(fileName: string): string {
  const last = fileName.replace(/\\/g, '/').split('/').pop() ?? ''
  const base = last.replace(/[<>:"|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim()
  const stem = base.replace(/\.pdf$/i, '').replace(/^\.+/, '').trim() || 'note'
  return `${stem}.pdf`
}
