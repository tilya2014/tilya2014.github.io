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
 * Protocol: postMessage({ source, snapshot }) in,
 *           postMessage(result) out — result is JSON-serializable.
 */
import { runScriptSource } from './scriptApi.js';

self.onmessage = (event) => {
  const { source, snapshot } = event.data ?? {};
  let out;
  try {
    out = runScriptSource(String(source ?? ''), snapshot);
  } catch (err) {
    // Should not happen, but never leave the main thread hanging.
    out = {
      values: Array.isArray(snapshot?.values) ? snapshot.values : [],
      logs: [],
      result: null,
      resultPresent: false,
      error: { name: 'Error', message: String(err?.message ?? err) },
    };
  }
  self.postMessage(out);
};
