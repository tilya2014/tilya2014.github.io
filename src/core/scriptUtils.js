/**
 * core/scriptUtils.js
 *
 * Predefined helper functions injected into EVERY user script's global
 * scope (see runScriptSource in core/scriptApi.js). Pure JavaScript —
 * no DOM, no Vue — like the rest of core/.
 *
 * Conventions:
 *  - Positional: find() locates cells and returns their A1-style IDs
 *    (or an index for plain arrays/strings).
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
import { cellToLabel } from './cellRef.js';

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

/**
 * Compare a cell's stored value against a search value. Sheet cells are
 * always strings, so `find(range, 3)` must also match the cell "3":
 * loose compare via String(), with null/undefined meaning "empty cell".
 */
function cellMatches(cell, value) {
  if (value === null || value === undefined) return cell === '';
  return cell === value || String(cell) === String(value);
}

/** True when the object looks like a range from the script API. */
function isRangeObject(v) {
  return !!v && typeof v === 'object' && Array.isArray(v.values) &&
    Number.isInteger(v.startRow) && Number.isInteger(v.startCol);
}

/**
 * Position of the FIRST cell equal to `value`, scanned row by row.
 * Accepts a range object (sheet.getRange/getDataRange/selection → returns
 * its absolute A1-style cell id, e.g. "B3"), a 2D grid (sheet.getData(),
 * assumed to start at A1 → cell id), a 1D array (→ index), or a string
 * (→ character index). Returns null when nothing matches.
 *
 *   find(sheet.getRange("A1:C10"), "Ana")   // "B2" or null
 *   find(sheet.getData(), 3)                // matches the cell "3" too
 *   find(sheet.getDataRange(), null)        // first empty cell id
 *   find(names, "Ana")                      // 1 — index into the 1D array
 */
export function find(container, value) {
  if (isRangeObject(container)) {
    const grid = container.values; // snapshot: absolute position + values
    for (let r = 0; r < grid.length; r++) {
      for (let c = 0; c < grid[r].length; c++) {
        if (cellMatches(grid[r][c], value)) {
          return cellToLabel(container.startRow + r, container.startCol + c);
        }
      }
    }
    return null;
  }
  if (Array.isArray(container)) {
    if (Array.isArray(container[0])) {
      // 2D grid without position info: assume it starts at A1.
      for (let r = 0; r < container.length; r++) {
        for (let c = 0; c < container[r].length; c++) {
          if (cellMatches(container[r][c], value)) return cellToLabel(r, c);
        }
      }
      return null;
    }
    for (let i = 0; i < container.length; i++) {
      if (cellMatches(container[i], value)) return i;
    }
    return null;
  }
  if (typeof container === 'string') {
    const target = value === null || value === undefined ? '' : String(value);
    const i = container.indexOf(target);
    return i === -1 ? null : i;
  }
  return null;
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
