/**
 * core/scriptWorker.js
 *
 * Web Worker entry point for user scripts. Scripts run OFF the main thread,
 * isolated from the page (no DOM, no window, no Vue access — only the
 * sandboxed `sheet` API built by core/scriptApi.js). This means:
 *
 *  - a buggy/malicious script cannot touch the application or the network
 *    (no DOM/network in scope; `new Function` body only sees our args)
 *  - an infinite loop freezes the worker, not the UI — the runner
 *    (composables/useScriptRunner.js) terminates the worker on timeout
 *    and re-spawns a fresh one for the next run.
 *
 * Protocol: postMessage({ source, snapshot, targetIndex }) in,
 *           postMessage(result) out — result is JSON-serializable.
 * `targetIndex` selects the WRITABLE sheet (trigger runs edit their
 * target sheet, which need not be the active one); absent = active sheet.
 */
import { runScriptSource } from './scriptApi.js';

self.onmessage = (event) => {
  const { source, snapshot, targetIndex } = event.data ?? {};
  let out;
  try {
    out = runScriptSource(String(source ?? ''), snapshot, targetIndex ?? null);
  } catch (err) {
    // Should not happen, but never leave the main thread hanging.
    // Echo back the writable sheet's grid so a UI never blanks on failure.
    // Snapshot is either the multi-sheet shape { sheets, activeIndex } or
    // the legacy single-sheet shape { values }.
    let fallback = [];
    if (Array.isArray(snapshot?.sheets) && snapshot.sheets.length > 0) {
      const base = Number.isInteger(targetIndex) ? targetIndex : (snapshot.activeIndex | 0);
      const idx = Math.min(Math.max(base, 0), snapshot.sheets.length - 1);
      fallback = snapshot.sheets[idx]?.values ?? [];
    } else if (Array.isArray(snapshot?.values)) {
      fallback = snapshot.values;
    }
    out = {
      values: fallback,
      logs: [],
      result: null,
      resultPresent: false,
      error: { name: 'Error', message: String(err?.message ?? err) },
    };
  }
  self.postMessage(out);
};
