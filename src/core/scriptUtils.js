/**
 * core/scriptUtils.js
 *
 * Predefined helper functions injected into EVERY user script's global
 * scope (see runScriptSource in core/scriptApi.js). Pure JavaScript —
 * no DOM, no Vue — like the rest of core/.
 *
 * Conventions:
 *  - Flexible input: every aggregation accepts a single number, an
 *    array, a 2D grid (e.g. `sheet.getData()`), a range object (e.g.
 *    `sheet.getRange("A1:B5")` or `sheet.selection`), or any mix —
 *    all arguments are flattened recursively.
 *    Example:  sum(sheet.getRange("A1:A10"), sheet.getData(), 5)
 *  - Numeric rules: only finite numbers count. Empty/whitespace
 *    strings, non-numeric strings ("12px"), booleans, null and
 *    undefined are ignored; numeric strings ("12", " 3 ") are parsed.
 *  - Empty input: sum/count return 0, everything else returns null,
 *    so a missing column shows up as null instead of silently 0.
 */

/** Skip anything that is not (or does not contain) a finite number. */
function collectNumbers(value, out) {
  if (value === null || value === undefined) return;
  if (typeof value === 'boolean') return;
  if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, out);
    return;
  }
  // Range objects (or anything exposing a `.values` 2D array).
  if (typeof value === 'object' && Array.isArray(value.values)) {
    for (const row of value.values) collectNumbers(row, out);
    return;
  }
  if (typeof value === 'string' && value.trim() === '') return;
  const n = Number(value);
  if (Number.isFinite(n)) out.push(n);
}

function toNumbers(args) {
  const out = [];
  for (const arg of args) collectNumbers(arg, out);
  return out;
}

/** Strict numeric sum. sum([]) === 0. Accepts numbers, grids, ranges, mixes. */
export function sum(...args) {
  let total = 0;
  for (const n of toNumbers(args)) total += n;
  return total;
}

/** Arithmetic mean of all numbers found. null when there are none. */
export function average(...args) {
  const ns = toNumbers(args);
  if (ns.length === 0) return null;
  let total = 0;
  for (const n of ns) total += n;
  return total / ns.length;
}

/** Shorter alias of average. */
export const avg = average;

/** Smallest number found (reduce, not spread — grids can be huge). null when none. */
export function min(...args) {
  const ns = toNumbers(args);
  return ns.length ? ns.reduce((a, b) => Math.min(a, b)) : null;
}

/** Largest number found. null when none. */
export function max(...args) {
  const ns = toNumbers(args);
  return ns.length ? ns.reduce((a, b) => Math.max(a, b)) : null;
}

/** How many cells contained a number. count(grid) — useful with text mixed in. */
export function count(...args) {
  return toNumbers(args).length;
}

/** Median (middle value; mean of the two middle values for even counts). null when none. */
export function median(...args) {
  const ns = toNumbers(args).sort((a, b) => a - b);
  if (ns.length === 0) return null;
  const mid = ns.length >> 1;
  return ns.length % 2 ? ns[mid] : (ns[mid - 1] + ns[mid]) / 2;
}

/**
 * Position of `value` in an array or string (strict ===, like Array.indexOf),
 * or -1 when absent. indexOf(names, "Ana") — container first, like `arr.indexOf`.
 */
export function indexOf(container, value) {
  if (Array.isArray(container) || typeof container === 'string') {
    return container.indexOf(value);
  }
  return -1;
}

/** Whether an array or string contains `value` (strict ===). */
export function includes(container, value) {
  if (Array.isArray(container) || typeof container === 'string') {
    return container.includes(value);
  }
  return false;
}

/** Array with duplicate elements removed (first occurrence wins). */
export function unique(array) {
  return Array.isArray(array) ? [...new Set(array)] : [];
}

/** Deep-flatten any (nested) array into a single 1D array. */
export function flatten(array) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) { for (const item of v) walk(item); return; }
    out.push(v);
  };
  walk(array);
  return out;
}
