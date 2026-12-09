/**
 * Scripts injected into the page. Strings, not functions, so they survive serialization over the
 * Stagehand RPC unchanged and run identically on every navigation (addInitScript) and right now (evaluate).
 *
 * The Stagehand v4 Page has no route()/on('dialog') API, so both are done in-page:
 *  - native alert/confirm/prompt are replaced by stubs that consume a queue of scripted answers;
 *  - fetch is wrapped to record failures and to inject faults ("server unreachable", "responds 500").
 * Limitation (documented in PLAN.md): the app's call into window.prompt/confirm is exercised, the browser's
 * own dialog chrome is not. Service-worker/XHR traffic is not wrapped.
 */
export const HOOKS_SCRIPT = `(() => {
  if (window.__tnk) return;
  const t = window.__tnk = { dialogs: [], queue: [], errors: [], net: [], faults: [] };
  const take = (type, message) => {
    const i = t.queue.findIndex(q => q.type === type && (!q.includes || String(message).includes(q.includes)));
    return i >= 0 ? t.queue.splice(i, 1)[0] : null;
  };
  window.alert = (m) => { const q = take('alert', m); t.dialogs.push({ type: 'alert', message: String(m ?? ''), answer: null, expected: !!q }); };
  window.confirm = (m) => { const q = take('confirm', m); const a = q ? q.accept !== false : false; t.dialogs.push({ type: 'confirm', message: String(m ?? ''), answer: a, expected: !!q }); return a; };
  window.prompt = (m, d) => { const q = take('prompt', m); const a = q ? (q.accept === false ? null : (q.text ?? d ?? '')) : null; t.dialogs.push({ type: 'prompt', message: String(m ?? ''), answer: a, expected: !!q }); return a; };
  // A beforeunload prompt (unsaved edits) would freeze CDP with nobody to accept it: swallow it before the app's handlers run.
  window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);
  window.addEventListener('error', (e) => t.errors.push(String(e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => t.errors.push('unhandledrejection: ' + String(e.reason && (e.reason.message || e.reason))));
  const of = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input.url || String(input));
    const method = ((init && init.method) || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
    const f = t.faults.find(f => f.times !== 0 && new RegExp(f.match).test(url) && (!f.method || f.method === method));
    if (f) {
      if (f.times > 0) f.times--;
      t.net.push({ url, method, status: f.status || 0, injected: true });
      if (f.mode === 'abort') throw new TypeError('Failed to fetch');
      return new Response(f.body || '{"error":"injected"}', { status: f.status || 500, headers: { 'content-type': 'application/json' } });
    }
    try {
      const r = await of(input, init);
      if (r.status >= 400) t.net.push({ url, method, status: r.status, injected: false });
      return r;
    } catch (e) {
      t.net.push({ url, method, status: 0, injected: false, error: String(e) });
      throw e;
    }
  };
})()`

/** Deterministic DOM facts used by the failure classifier. Returns a JSON string. */
export const PROBE_SCRIPT = `(() => {
  const txt = (document.body && document.body.innerText) || '';
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const modals = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open]')].filter(vis);
  const toasts = [...document.querySelectorAll('[role="status"],[role="alert"],[data-toast]')].filter(vis);
  return JSON.stringify({
    path: location.pathname,
    lockScreen: /Unlock your vault/.test(txt),
    createVaultScreen: /Create your vault/.test(txt),
    vaultUnreachable: /Couldn.t reach your vault/.test(txt),
    loading: /Checking vault/.test(txt) || !!document.querySelector('[aria-busy="true"]'),
    onLogin: location.pathname.startsWith('/login'),
    modalText: modals.length ? modals[modals.length - 1].innerText.slice(0, 300) : null,
    toastText: toasts.length ? toasts[toasts.length - 1].innerText.slice(0, 200) : null,
  });
})()`

export const READ_HOOKS = `JSON.stringify(window.__tnk ? { dialogs: window.__tnk.dialogs, errors: window.__tnk.errors, net: window.__tnk.net } : null)`
