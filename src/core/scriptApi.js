/**
 * core/scriptApi.js
 *
 * The sandboxed API that user scripts run against, plus the executor.
 * Pure JavaScript — no DOM, no Vue — so it runs identically inside the
 * script Web Worker (core/scriptWorker.js) and can be unit-tested.
 *
 * Scripts receive:
 *   - `sheet`   : read/write access to a COPY of the current grid
 *   - `console` : captured output, shown in the script panel
 *   - utilities : sum/average/min/max/indexOf/… from core/scriptUtils.js,
 *                 injected as extra function parameters (same mechanism)
 *
 * The returned `values` grid is the script's mutated working copy; the
 * store applies it to the live sheet as a single undoable operation
 * only when the script finishes without throwing.
 */
import { parseCellRef, parseRangeRef, cellToLabel } from './cellRef.js';
import * as scriptUtils from './scriptUtils.js';

const MAX_LOG_LINES = 200;

/** Serialize any value into a display string (console + result output). */
export function formatValue(v, { indent = 0 } = {}) {
  if (typeof v === 'string') return v;
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') {
    return String(v);
  }
  if (typeof v === 'function') return `ƒ ${v.name || 'anonymous'}()`;
  try {
    const seen = new WeakSet();
    const json = JSON.stringify(
      v,
      (key, val) => {
        if (typeof val === 'object' && val !== null) {
          if (seen.has(val)) return '[Circular]';
          seen.add(val);
        }
        return val;
      },
      indent,
    );
    return json ?? String(v);
  } catch {
    return Object.prototype.toString.call(v);
  }
}

/**
 * Build the script environment over a plain snapshot.
 *
 * @param {{ values: string[][], selection: {top:number,left:number,bottom:number,right:number} }} snapshot
 * @returns {{ sheet: object, console: object, values: string[][] }}
 */
export function createScriptEnv(snapshot) {
  const source = Array.isArray(snapshot?.values) ? snapshot.values : [['']];
  const numCols = source[0]?.length ?? 0;
  // Working copy: the script mutates this; the caller applies it afterwards.
  const values = source.map((row) => row.slice());

  const logs = [];
  function log(...args) {
    if (logs.length < MAX_LOG_LINES) {
      logs.push(args.map((a) => formatValue(a)).join(' '));
    } else if (logs.length === MAX_LOG_LINES) {
      logs.push('… further console output truncated.');
    }
  }

  /** Accepts "B2", {row, col}, or nothing when used together with numbers. */
  function normalizeCellRef(ref) {
    if (ref && typeof ref === 'object' &&
        Number.isInteger(ref.row) && Number.isInteger(ref.col)) {
      return { row: ref.row, col: ref.col };
    }
    const parsed = typeof ref === 'string' ? parseCellRef(ref.toUpperCase()) : null;
    if (!parsed) {
      throw new Error(
        `Invalid cell reference: ${formatValue(ref)}. Use "A1" style or {row, col}.`,
      );
    }
    return parsed;
  }

  /** Range object over the working copy, with bounds checking. */
  function makeRange(top, left, bottom, right) {
    if (top < 0 || left < 0 || bottom >= values.length || right >= numCols) {
      throw new RangeError(
        `Range is outside the sheet (${values.length} rows × ${numCols} columns).`,
      );
    }
    const startLabel = cellToLabel(top, left);
    const endLabel = cellToLabel(bottom, right);
    return {
      label: startLabel === endLabel ? startLabel : `${startLabel}:${endLabel}`,
      startRow: top,
      startCol: left,
      numRows: bottom - top + 1,
      numCols: right - left + 1,
      get values() {
        const grid = [];
        for (let r = top; r <= bottom; r++) grid.push(values[r].slice(left, right + 1));
        return grid;
      },
      getValues() {
        return this.values;
      },
      setValues(grid) {
        if (!Array.isArray(grid) || grid.some((row) => !Array.isArray(row))) {
          throw new TypeError('setValues expects a 2D array.');
        }
        // Validate everything first so a failure never writes partially.
        if (top + grid.length > values.length) {
          throw new RangeError('Grid is taller than the target range.');
        }
        for (const row of grid) {
          if (left + row.length > numCols) {
            throw new RangeError('Grid is wider than the target range.');
          }
        }
        grid.forEach((row, r) =>
          row.forEach((v, c) => {
            values[top + r][left + c] = v == null ? '' : String(v);
          }),
        );
      },
    };
  }

  const sel = snapshot?.selection ?? { top: 0, left: 0, bottom: 0, right: 0 };

  const sheet = {
    /** Number of rows currently in the sheet. */
    get numRows() {
      return values.length;
    },
    /** Number of columns currently in the sheet. */
    get numCols() {
      return numCols;
    },

    /** Cell value as string ('' when empty). Accepts "B2", {row,col} or (row, col). */
    getValue(a, b) {
      const { row, col } =
        typeof a === 'number' ? { row: a, col: b } : normalizeCellRef(a);
      if (row < 0 || row >= values.length || col < 0 || col >= numCols) return '';
      return values[row][col];
    },

    /** Set a cell value (coerced to string). setValue("B2", v) or setValue(row, col, v). */
    setValue(a, b, maybeValue) {
      const numeric = typeof a === 'number';
      const { row, col } = numeric ? { row: a, col: b } : normalizeCellRef(a);
      const value = numeric ? maybeValue : b;
      if (row < 0 || row >= values.length || col < 0 || col >= numCols) {
        throw new RangeError(
          `Cell ${cellToLabel(row, col)} is outside the sheet ` +
          `(${values.length} rows × ${numCols} columns).`,
        );
      }
      values[row][col] = value == null ? '' : String(value);
    },

    /** Range object for "A1" or "A1:B5" references. */
    getRange(ref) {
      const parsed = parseRangeRef(ref);
      if (!parsed) {
        throw new Error(`Invalid range: ${formatValue(ref)}. Use "A1" or "A1:B5".`);
      }
      return makeRange(parsed.top, parsed.left, parsed.bottom, parsed.right);
    },

    /** Range covering all non-empty cells (A1 when the sheet is empty). */
    getDataRange() {
      let bottom = -1;
      let right = -1;
      for (let r = 0; r < values.length; r++) {
        for (let c = 0; c < numCols; c++) {
          if (values[r][c] !== '') {
            if (r > bottom) bottom = r;
            if (c > right) right = c;
          }
        }
      }
      return bottom === -1
        ? makeRange(0, 0, 0, 0)
        : makeRange(0, 0, bottom, right);
    },

    /** 2D array of strings covering the used region. */
    getData() {
      return sheet.getDataRange().values;
    },

    /** Write a 2D array of strings starting at A1. */
    setData(grid) {
      sheet.getRange(`A1:${cellToLabel(values.length - 1, numCols - 1)}`).setValues(grid);
    },

    /** Range object for the user's current selection. */
    get selection() {
      return makeRange(sel.top, sel.left, sel.bottom, sel.right);
    },
  };

  const consoleShim = {
    log,
    info: log,
    warn: log,
    error: log,
    debug: log,
    table: log,
  };

  return { sheet, console: consoleShim, values };
}

/**
 * Execute a script source string against a snapshot.
 * Returns { values, logs, result, resultPresent, error } — fully serializable.
 *
 * @param {string} source
 * @param {{ values: string[][], selection: object }} snapshot
 */
export function runScriptSource(source, snapshot) {
  const env = createScriptEnv(snapshot);
  let result;
  let error = null;
  try {
    // The IIFE wrapper lets scripts use top-level `return`.
    // Utilities ride along as extra parameters — scripts cannot reach
    // the module itself, only these named functions.
    const utilNames = Object.keys(scriptUtils);
    const fn = new Function(
      'sheet',
      'console',
      ...utilNames,
      `"use strict";\nreturn (function () {\n${source}\n})();`,
    );
    result = fn(env.sheet, env.console, ...Object.values(scriptUtils));
  } catch (err) {
    error = {
      name: (err && err.name) || 'Error',
      message: String((err && err.message) || err),
    };
  }
  return {
    values: env.values,
    logs: env.logs,
    result: error ? null : formatValue(result),
    resultPresent: !error && result !== undefined,
    error,
  };
}
