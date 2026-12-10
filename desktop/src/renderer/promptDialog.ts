/**
 * Electron does not implement `window.prompt`. A small in-page dialog stands in
 * for it (rename, link URL). Plain DOM, no dependency on the app's components,
 * so it works on every screen including the unlock gate.
 */
export function promptText(message: string, defaultValue = ''): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.dataset.testid = 'prompt-dialog'
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)'

    const box = document.createElement('form')
    box.style.cssText = 'min-width:320px;max-width:90vw;padding:16px;border-radius:10px;background:var(--bg,#fff);color:var(--fg,#111);border:1px solid var(--border,#ccc);box-shadow:0 10px 30px rgba(0,0,0,.35);font:14px system-ui,sans-serif'
    const label = document.createElement('label')
    label.textContent = message
    label.style.cssText = 'display:block;margin-bottom:8px'
    const input = document.createElement('input')
    input.type = 'text'
    input.value = defaultValue
    input.name = 'prompt-value'
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:8px;border-radius:6px;border:1px solid var(--border,#ccc);background:transparent;color:inherit'
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:12px'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = 'Cancel'
    const ok = document.createElement('button')
    ok.type = 'submit'
    ok.textContent = 'OK'
    for (const b of [cancel, ok]) b.style.cssText = 'padding:6px 14px;border-radius:6px;border:1px solid var(--border,#ccc);background:transparent;color:inherit;cursor:pointer'
    ok.style.background = 'var(--accent,#6d5dfc)'
    ok.style.color = '#fff'
    row.append(cancel, ok)
    box.append(label, input, row)
    overlay.append(box)

    const previous = document.activeElement as HTMLElement | null
    const done = (value: string | null) => {
      overlay.remove()
      previous?.focus?.()
      resolve(value)
    }
    box.addEventListener('submit', (e) => {
      e.preventDefault()
      done(input.value)
    })
    cancel.addEventListener('click', () => done(null))
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        done(null)
      }
    })
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) done(null)
    })
    document.body.append(overlay)
    input.focus()
    input.select()
  })
}
