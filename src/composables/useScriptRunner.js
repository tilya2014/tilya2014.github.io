/**
 * composables/useScriptRunner.js
 *
 * Owns the script Web Worker's lifecycle:
 *  - one worker, created lazily, reused across runs
 *  - each run posts { source, snapshot, targetIndex } and resolves with
 *    the worker's result; concurrent runs are rejected (busy) — unless
 *    `runQueued` is used (trigger runs wait in a small FIFO instead)
 *  - a watchdog kills the worker after `timeoutMs` (default 5 s) so an
 *    infinite loop cannot hang the app — the next run spawns a fresh worker
 *  - `dispose()` terminates the worker (used on hot reload / teardown)
 *
 * The worker entry is a plain ES module, so it works with a static file
 * server and needs no build step.
 */
const DEFAULT_TIMEOUT_MS = 5000;

export function createScriptRunner({
  workerUrl = new URL('../core/scriptWorker.js', import.meta.url),
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  let worker = null;
  let pending = null; // { resolve, timer, worker }
  const queue = []; // { source, snapshot, targetIndex, resolve } waiting runs

  function spawn() {
    // Cache-bust the worker entry: browsers heuristically cache scripts
    // without Cache-Control headers, and a stale worker file would run
    // outdated code. A version param forces a fresh fetch each spawn.
    const url = new URL(workerUrl, window.location.href);
    url.searchParams.set('v', String(Date.now()));
    worker = new Worker(url, { type: 'module' });
    return worker;
  }

  function dispose() {
    const busyResult = {
      values: [], logs: [], result: null, resultPresent: false,
      error: { name: 'TerminatedError', message: 'Script runner was disposed.' },
    };
    for (const item of queue.splice(0)) item.resolve(busyResult);
    if (pending) {
      clearTimeout(pending.timer);
      pending.resolve(busyResult);
      pending = null;
    }
    if (worker) worker.terminate();
    worker = null;
  }

  /** Start the next queued run, if any (called after a run finishes). */
  function pump() {
    if (pending || queue.length === 0) return;
    const item = queue.shift();
    startRun(item.source, item.snapshot, item.targetIndex, item.resolve);
  }

  /**
   * Run a script source string against a snapshot.
   * @param {string} source  user code
   * @param {{ values: string[][], selection: object }} snapshot  grid copy + selection
   * @param {number|null} targetIndex  writable sheet index (default: active)
   * @returns {Promise<{values: string[][], logs: string[], result: string|null,
   *                    resultPresent: boolean, error: {name,message}|null}>}
   */
  function run(source, snapshot, targetIndex = null) {
    if (pending) {
      return Promise.resolve({
        values: [], logs: [], result: null, resultPresent: false,
        error: { name: 'BusyError', message: 'A script is already running.' },
      });
    }
    return new Promise((resolve) => {
      startRun(source, snapshot, targetIndex, resolve);
    });
  }

  /**
   * Like `run`, but waits in a FIFO queue when the worker is busy instead
   * of returning a BusyError. Used by trigger runs, which should not be
   * dropped just because a manual run is in flight.
   */
  function runQueued(source, snapshot, targetIndex = null) {
    return new Promise((resolve) => {
      if (pending) {
        queue.push({ source, snapshot, targetIndex, resolve });
        return;
      }
      startRun(source, snapshot, targetIndex, resolve);
    });
  }

  function startRun(source, snapshot, targetIndex, resolve) {
    const w = worker ?? spawn();
    const timer = setTimeout(() => {
      // The worker is stuck (infinite loop) — kill it so the next run
      // spawns a fresh one instead of waiting on a dead worker.
      w.terminate();
      if (worker === w) worker = null;
      finish({
        values: [], logs: [], result: null, resultPresent: false,
        error: { name: 'TimeoutError', message: `Script exceeded ${timeoutMs / 1000}s and was stopped (possible infinite loop).` },
      });
    }, timeoutMs);
    pending = { resolve, timer, worker: w };

    w.onmessage = (event) => finish(event.data);
    w.onerror = (event) => {
      if (pending?.worker === w) {
        w.terminate();
        if (worker === w) worker = null;
        finish({
          values: [], logs: [], result: null, resultPresent: false,
          error: { name: 'ScriptError', message: String(event.message || 'The script worker failed.') },
        });
      }
    };

    function finish(result) {
      if (!pending || pending.worker !== w) return; // stale callback
      clearTimeout(pending.timer);
      pending = null;
      w.onmessage = null;
      w.onerror = null;
      resolve(result);
      pump();
    }

    w.postMessage({ source, snapshot, targetIndex: targetIndex ?? null });
  }

  return { run, runQueued, dispose };
}
