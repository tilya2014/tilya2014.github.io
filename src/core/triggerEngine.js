/**
 * core/triggerEngine.js
 *
 * Pure decision logic for "onchange" trigger scripts (no Vue, no DOM —
 * unit-testable with node --test). The store (composables/useSpreadsheet.js)
 * owns the timing: it diffs the workbook grid before/after every user
 * mutation, debounces, and asks this module WHICH triggers should fire.
 *
 * A change is summarised as a bounding RECTANGLE of the edited cells
 * (cheap, small, and good enough for range membership tests).
 */
import { parseRangeRef } from './cellRef.js';

/**
 * Bounding rectangle of the cells that differ between two grids, or null
 * when the grids are equal. Grids are string[][], compared cell-by-cell
 * over their UNION extent (a row/col added by setData counts as changed).
 *
 * @param {string[][]} before
 * @param {string[][]} after
 * @returns {{top:number,left:number,bottom:number,right:number}|null}
 */
export function diffGrids(before, after) {
  const b = Array.isArray(before) ? before : [];
  const a = Array.isArray(after) ? after : [];
  const rows = Math.max(b.length, a.length);
  let top = Infinity;
  let left = Infinity;
  let bottom = -1;
  let right = -1;
  for (let r = 0; r < rows; r++) {
    const bRow = b[r] ?? [];
    const aRow = a[r] ?? [];
    const cols = Math.max(bRow.length, aRow.length);
    for (let c = 0; c < cols; c++) {
      if ((bRow[c] ?? '') !== (aRow[c] ?? '')) {
        if (r < top) top = r;
        if (c < left) left = c;
        if (r > bottom) bottom = r;
        if (c > right) right = c;
      }
    }
  }
  if (bottom === -1) return null; // no changes
  return { top, left, bottom, right };
}

/** True when two bounding rectangles overlap or touch. */
export function rectsOverlap(a, b) {
  return a.top <= b.bottom && b.top <= a.bottom &&
    a.left <= b.right && b.left <= a.right;
}

/**
 * Validate one script's trigger against the workbook's current sheet
 * names. Returns the resolved trigger `{ sheetName, range }` (range null =
 * whole sheet, unparseable refs degrade to whole sheet) or null when the
 * trigger cannot run (not a trigger, disabled, sheet missing/renamed).
 */
export function resolveTrigger(script, sheetNames) {
  if (!script || script.mode !== 'onchange' || script.enabled === false) return null;
  const name = script.trigger?.sheetName;
  if (typeof name !== 'string' || !sheetNames.includes(name)) return null;
  let range = null;
  const raw = script.trigger?.range;
  if (typeof raw === 'string' && raw.trim() !== '') {
    range = parseRangeRef(raw); // null on parse failure → whole sheet
  }
  return { sheetName: name, range };
}

/**
 * Which of the given trigger scripts should fire for a change on one
 * sheet? `changedRect` is the bounding rect of the edits (diffGrids);
 * a null changedRect means "no changes" (nothing fires).
 *
 * @param {Array} scripts  trigger-mode script entries
 * @param {{sheetName:string, changedRect:object|null, sheetNames:string[]}} change
 * @returns {Array} the subset of scripts whose trigger was hit
 */
export function triggersHit(scripts, { sheetName, changedRect, sheetNames }) {
  if (!changedRect) return [];
  const hit = [];
  for (const script of scripts) {
    const trigger = resolveTrigger(script, sheetNames);
    if (!trigger) continue;
    if (trigger.sheetName !== sheetName) continue;
    if (trigger.range === null || rectsOverlap(changedRect, trigger.range)) {
      hit.push(script);
    }
  }
  return hit;
}

/* ------------------------------------------------------------------ */
/* Runaway guard                                                       */
/* ------------------------------------------------------------------ */

/**
 * Counts auto-runs in a sliding window and reports when the limit is
 * exceeded — a trigger that edits its own (or an overlapping) range must
 * not loop forever. Used by the store around every automatic run.
 */
export function createRunawayGuard({ maxRuns = 10, windowMs = 5000 } = {}) {
  const stamps = [];

  /** Record one auto-run "now"; returns true when the limit is exceeded. */
  function note(now = Date.now()) {
    stamps.push(now);
    while (stamps.length > 0 && now - stamps[0] > windowMs) stamps.shift();
    return stamps.length > maxRuns;
  }

  /** Forget all recorded runs (e.g. when automation is toggled off). */
  function reset() {
    stamps.length = 0;
  }

  return { note, reset };
}
