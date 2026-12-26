/**
 * core/scriptApi.js
 *
 * The sandboxed API that user scripts run against, plus the executor.
 * Pure JavaScript — no DOM, no Vue — so it runs identically inside the
 * script Web Worker (core/scriptWorker.js) and can be unit-tested.
 *
 * Scripts receive:
 *   - `sheet`    : read/write access to a COPY of the ACTIVE grid
 *                  (fully backwards compatible with the single-sheet API),
 *                  including cell FORMATTING: `sheet.setFormat("B2", {...})`,
 *                  `sheet.getRange("A1:C3").setBackgroundColor("#ffee00")`
 *                  and friends (bg/color accept hex strings, null clears;
 *                  `link` takes "https://…", "mailto:…" or "#Sheet1!A1")
 *   - `workbook` : read access to every sheet — `names`, `activeName`,
 *                  `getSheet(nameOrIndex)` with the same read surface
 *                  (getData / getRange().values / getValue). Writes to
 *                  non-active sheets throw a clear error (read-only v1).
 *   - `console`  : captured output, shown in the script panel
 *   - utilities  : sum/average/min/max/indexOf/… from core/scriptUtils.js,
 *                  injected as extra function parameters (same mechanism)
 *
 * Snapshots come in two shapes:
 *   { sheets: [{name, values, styles}], activeIndex, selection }  (current)
 *   { values, selection }                                         (legacy)
 * where `styles` is a sparse map { "r:c": {…style} }.
 *
 * The result carries `values` (mutated copy of the ACTIVE sheet) and
 * `styles` (every cell whose formatting a script touched — an empty
 * style means "cleared"); the store applies both to the live sheet as a
 * single undoable operation, only when the script finishes without
 * throwing.
 */
import { parseCellRef, parseRangeRef, cellToLabel, rangeToRefLabel } from './cellRef.js';
import { normalizeLink } from './links.js';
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
 * Normalize a snapshot into { sheets: [{name, values}], activeIndex, selection }.
 * Accepts the legacy single-sheet shape ({ values }) too.
 */
export function normalizeSnapshot(snapshot) {
  let sheets;
  if (Array.isArray(snapshot?.sheets) && snapshot.sheets.length) {
    sheets = snapshot.sheets.map((s, i) => ({
      name: typeof s?.name === 'string' && s.name ? s.name : `Sheet${i + 1}`,
      values: Array.isArray(s?.values) ? s.values : [['']],
      styles: normalizeStyles(s?.styles),
    }));
  } else {
    sheets = [{ name: 'Sheet1', values: Array.isArray(snapshot?.values) ? snapshot.values : [['']], styles: {} }];
  }
  const activeIndex = Math.min(
    Math.max(Number.isInteger(snapshot?.activeIndex) ? snapshot.activeIndex : 0, 0),
    sheets.length - 1,
  );
  const selection = snapshot?.selection ?? { top: 0, left: 0, bottom: 0, right: 0 };
  // Dashboard runs attach the live control values; other runs get none.
  const controls =
    snapshot?.controls && typeof snapshot.controls === 'object'
      ? { ...snapshot.controls }
      : null;
  return { sheets, activeIndex, selection, controls };
}

/** Deep-copy a sparse { "r:c": {…style} } map (dropping junk entries). */
function normalizeStyles(styles) {
  const out = {};
  if (styles && typeof styles === 'object') {
    for (const [key, style] of Object.entries(styles)) {
      if (/^\d+:\d+$/.test(key) && style && typeof style === 'object') {
        out[key] = { ...style };
      }
    }
  }
  return out;
}

/**
 * Validate a color argument: null/undefined/'' clears it, otherwise it
 * must be a hex string (#rgb or #rrggbb). Returns a normalized lowercase
 * value ('#rrggbb' stays as given, lowercased) or null.
 */
export function normalizeColor(value, what = 'color') {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim())) {
    throw new TypeError(
      `Invalid ${what}: ${formatValue(value)}. Use a hex string like "#ff0000" or null to clear.`,
    );
  }
  return value.trim().toLowerCase();
}

/** Validate an alignment argument. */
function normalizeAlign(value) {
  if (value == null || value === '') return null;
  if (!['left', 'center', 'right'].includes(value)) {
    throw new TypeError(`Invalid align: ${formatValue(value)}. Use "left", "center" or "right".`);
  }
  return value;
}

/**
 * Validate a property bag ({bg, color, bold, italic, underline, align,
 * link}), throwing on the first bad entry. Returns a NEW object; null
 * values mean "clear this property". "href" is an alias of "link".
 */
function normalizeStyleProps(props) {
  if (!props || typeof props !== 'object' || Array.isArray(props)) {
    throw new TypeError('setStyle expects an object like { bg: "#ffee00", bold: true }.');
  }
  const out = {};
  for (const key of Object.keys(props)) {
    const v = props[key];
    switch (key) {
      case 'bg': case 'backgroundColor': out.bg = normalizeColor(v, 'background color'); break;
      case 'color': case 'fontColor': out.color = normalizeColor(v, 'font color'); break;
      case 'bold': case 'italic': case 'underline': out[key] = !!v; break;
      case 'align': out.align = normalizeAlign(v); break;
      case 'link': case 'href': out.link = normalizeLink(v); break;
      default:
        throw new Error(
          `Unknown style property: "${key}". Supported: bg, color, bold, italic, underline, align, link.`,
        );
    }
  }
  return out;
}

/** Resolve a cell argument ("B2", {row,col}, or (row, col)) for read-only views. */
function resolveCellArg(a, b) {
  if (typeof a === 'number') return { row: a, col: b };
  if (a && typeof a === 'object' &&
      Number.isInteger(a.row) && Number.isInteger(a.col)) {
    return { row: a.row, col: a.col };
  }
  const parsed = typeof a === 'string' ? parseCellRef(a.toUpperCase()) : null;
  if (!parsed) {
    throw new Error(`Invalid cell reference: ${formatValue(a)}. Use "A1" style or {row, col}.`);
  }
  return parsed;
}

/**
 * Build a READ-ONLY sheet view over one copied grid (workbook.getSheet).
 * Writes throw — only the active sheet is writable in v1.
 */
function buildReadOnlyView(values, name, styles = {}) {
  const numCols = values[0]?.length ?? 0;
  function readOnly(op) {
    throw new Error(
      `Sheet "${name}" is read-only: scripts may only write to the active sheet in v1 ` +
      `(${op} is not allowed).`,
    );
  }
  return {
    name,
    get numRows() {
      return values.length;
    },
    get numCols() {
      return numCols;
    },
    getValue(a, b) {
      const { row, col } = resolveCellArg(a, b);
      if (row < 0 || row >= values.length || col < 0 || col >= numCols) return '';
      return values[row][col];
    },
    /** Formatting of one cell ({}) — the same read surface as the writable sheet. */
    getFormat(a, b) {
      const { row, col } = resolveCellArg(a, b);
      return { ...(styles[`${row}:${col}`] ?? {}) };
    },
    getData() {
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
      if (bottom === -1) return [['']];
      const grid = [];
      for (let r = 0; r <= bottom; r++) grid.push(values[r].slice(0, right + 1));
      return grid;
    },
    getRange(ref) {
      const parsed = parseRangeRef(ref);
      if (!parsed) throw new Error(`Invalid range: ${formatValue(ref)}. Use "A1" or "A1:B5".`);
      const { top, left, bottom, right } = parsed;
      if (top < 0 || left < 0 || bottom >= values.length || right >= numCols) {
        throw new RangeError(`Range is outside "${name}" (${values.length} rows × ${numCols} columns).`);
      }
      return {
        label: rangeToRefLabel(top, left, bottom, right),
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
        setValues() {
          readOnly('setValues');
        },
      };
    },
    setValue() {
      readOnly('setValue');
    },
    setData() {
      readOnly('setData');
    },
    setFormat() {
      readOnly('setFormat');
    },
  };
}

/**
 * Build the script environment over a plain snapshot.
 *
 * `writableIndex` selects which sheet `sheet` points at (and may write).
 * It defaults to the workbook's active sheet; trigger runs pass the
 * index of their TARGET sheet so a script can edit a sheet the user is
 * not currently looking at.
 *
 * @param {object} snapshot  { sheets, activeIndex, selection } (or legacy { values, selection })
 * @param {number|null} writableIndex  index of the writable sheet (default: active)
 * @returns {{ sheet: object, workbook: object, console: object, values: string[][], logs: string[] }}
 */
export function createScriptEnv(snapshot, writableIndex = null) {
  const norm = normalizeSnapshot(snapshot);
  const sheets = norm.sheets;
  const activeIndex = norm.activeIndex;
  // Working copies: the script mutates these; the caller applies the
  // writable one afterwards.
  const copies = sheets.map((s) => s.values.map((row) => row.slice()));
  const target =
    Number.isInteger(writableIndex) && writableIndex >= 0 && writableIndex < copies.length
      ? writableIndex
      : activeIndex;
  const source = copies[target];
  const numCols = source[0]?.length ?? 0;
  const values = source;

  // Working copy of the writable sheet's formatting, keyed "r:c".
  // `formatTouched` records every key a script writes to (even when it
  // ends up clearing the style) so the store can diff against the live
  // sheet.
  const styles = normalizeStyles(sheets[target]?.styles);
  const formatTouched = new Set();

  const logs = [];
  function log(...args) {
    if (logs.length < MAX_LOG_LINES) {
      logs.push(args.map((a) => formatValue(a)).join(' '));
    } else if (logs.length === MAX_LOG_LINES) {
      logs.push('… further console output truncated.');
    }
  }

  // Dashboard controls: reads come from the snapshot's live values (a
  // write made earlier in the SAME run wins), writes are staged in
  // `controlUpdates` and returned to the store — which applies them to
  // the real widgets after the run. Plain object reads (typeof controls
  // etc.) stay undefined-ish rather than blowing up.
  const baseControls = norm.controls ?? {};
  const controlUpdates = {};
  const controls = new Proxy({}, {
    get(_target, key) {
      if (typeof key !== 'string') return undefined;
      if (key in controlUpdates) return controlUpdates[key];
      return baseControls[key] ?? '';
    },
    set(_target, key, value) {
      if (typeof key !== 'string') return false;
      controlUpdates[key] = value == null ? '' : String(value);
      return true;
    },
    has(_target, key) {
      return typeof key === 'string' && (key in controlUpdates || key in baseControls);
    },
    ownKeys() {
      return [...new Set([...Object.keys(baseControls), ...Object.keys(controlUpdates)])];
    },
    getOwnPropertyDescriptor(_target, key) {
      if (typeof key !== 'string') return undefined;
      if (!(key in controlUpdates) && !(key in baseControls)) return undefined;
      return { enumerable: true, configurable: true, value: controls[key] };
    },
  });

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
    return {
      label: rangeToRefLabel(top, left, bottom, right),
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

      /* --- formatting ------------------------------------------- */

      /** Style copy of one cell inside the range ({} when unformatted). */
      getStyle(row, col) {
        const r = top + (row ?? 0);
        const c = left + (col ?? 0);
        return { ...(styles[`${r}:${c}`] ?? {}) };
      },

      /** 2D array of style copies covering the range. */
      getStyles() {
        const grid = [];
        for (let r = top; r <= bottom; r++) {
          const row = [];
          for (let c = left; c <= right; c++) {
            row.push({ ...(styles[`${r}:${c}`] ?? {}) });
          }
          grid.push(row);
        }
        return grid;
      },

      /** Merge validated style properties into every cell of the range. */
      setStyle(props) {
        const patch = normalizeStyleProps(props);
        for (let r = top; r <= bottom; r++) {
          for (let c = left; c <= right; c++) {
            applyStyle(`${r}:${c}`, patch);
          }
        }
      },

      /** Background color for the whole range; null clears it. */
      setBackgroundColor(color) {
        const bg = normalizeColor(color, 'background color');
        for (let r = top; r <= bottom; r++) {
          for (let c = left; c <= right; c++) applyStyle(`${r}:${c}`, { bg });
        }
      },

      /** Font color for the whole range; null clears it. */
      setFontColor(color) {
        const color2 = normalizeColor(color, 'font color');
        for (let r = top; r <= bottom; r++) {
          for (let c = left; c <= right; c++) applyStyle(`${r}:${c}`, { color: color2 });
        }
      },

      setBold(on = true) { this.setStyle({ bold: !!on }); },
      setItalic(on = true) { this.setStyle({ italic: !!on }); },
      setUnderline(on = true) { this.setStyle({ underline: !!on }); },
      setAlign(align) { this.setStyle({ align }); },

      /**
       * Hyperlink for the whole range: external ("https://…",
       * "mailto:…") or an internal anchor ("#Sheet1!A1", "#B2").
       * null/'' clears the link.
       */
      setHyperlink(href) { this.setStyle({ link: href }); },

      /** Remove the hyperlink from every cell of the range. */
      clearHyperlink() { this.setStyle({ link: null }); },
    };
  }

  /** Merge `patch` into the working styles under key "r:c" (nulls delete). */
  function applyStyle(key, patch) {
    formatTouched.add(key);
    const current = { ...(styles[key] ?? {}) };
    for (const [prop, value] of Object.entries(patch)) {
      if (value == null || value === false) delete current[prop];
      else current[prop] = value;
    }
    if (Object.keys(current).length === 0) delete styles[key];
    else styles[key] = current;
  }

  const sel = norm.selection;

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

    /** Style copy for one cell: sheet.getFormat("B2"). {} when plain. */
    getFormat(ref) {
      const { row, col } = normalizeCellRef(ref);
      if (row < 0 || row >= values.length || col < 0 || col >= numCols) return {};
      return { ...(styles[`${row}:${col}`] ?? {}) };
    },

    /**
     * Merge style properties into one cell:
     *   sheet.setFormat("B2", { bg: "#ffee00", color: "#333333", bold: true })
     * Properties set to null are cleared. Accepts "B2", {row,col} or
     * (row, col, props).
     */
    setFormat(a, b, maybeProps) {
      const numeric = typeof a === 'number';
      const { row, col } = numeric ? { row: a, col: b } : normalizeCellRef(a);
      const props = numeric ? maybeProps : b;
      if (row < 0 || row >= values.length || col < 0 || col >= numCols) {
        throw new RangeError(
          `Cell ${cellToLabel(row, col)} is outside the sheet ` +
          `(${values.length} rows × ${numCols} columns).`,
        );
      }
      applyStyle(`${row}:${col}`, normalizeStyleProps(props));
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

  /** Read/write access to every sheet; non-active ones are read-only. */
  const workbook = {
    /** Sheet names in tab order. */
    get names() {
      return sheets.map((s) => s.name);
    },
    /** Name of the sheet `sheet` points at (the writable one). */
    get activeName() {
      return sheets[target].name;
    },
    /** Index of the active sheet. */
    get activeIndex() {
      return activeIndex;
    },
    /**
     * Sheet by name or index. The writable sheet comes back fully writable
     * (same object as `sheet`); other sheets are read-only views.
     */
    getSheet(nameOrIndex) {
      let idx;
      if (typeof nameOrIndex === 'number') {
        idx = nameOrIndex;
      } else {
        idx = sheets.findIndex((s) => s.name === nameOrIndex);
      }
      if (idx < 0 || idx >= sheets.length) {
        throw new Error(
          `Unknown sheet: ${formatValue(nameOrIndex)}. ` +
          `Available: ${sheets.map((s) => s.name).join(', ')}.`,
        );
      }
      if (idx === target) return sheet;
      return buildReadOnlyView(copies[idx], sheets[idx].name, sheets[idx].styles);
    },
  };

  return { sheet, workbook, controls, controlUpdates, console: consoleShim, values, styles, formatTouched, logs };
}

/**
 * Execute a script source string against a snapshot.
 * Returns { values, logs, result, resultPresent, error } — fully serializable.
 *
 * @param {string} source
 * @param {{ values: string[][], selection: object }} snapshot
 * @param {number|null} writableIndex  index of the writable sheet (default: active)
 */
export function runScriptSource(source, snapshot, writableIndex = null) {
  const env = createScriptEnv(snapshot, writableIndex);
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
      'workbook',
      'controls',
      ...utilNames,
      `"use strict";\nreturn (function () {\n${source}\n})();`,
    );
    result = fn(env.sheet, env.console, env.workbook, env.controls, ...Object.values(scriptUtils));
  } catch (err) {
    error = {
      name: (err && err.name) || 'Error',
      message: String((err && err.message) || err),
    };
  }
  return {
    values: env.values,
    // Only cells whose formatting a script touched: { "r:c": {…} }, where
    // an empty style means the formatting was cleared.
    styles: error ? {} : Object.fromEntries(
      [...env.formatTouched].map((key) => [key, env.styles[key] ?? {}]),
    ),
    // Every key a script wrote formatting to (even cleared ones) — the
    // store needs this list to know WHICH cells to restyle.
    formatTouched: error ? [] : [...env.formatTouched],
    // Dashboard control writes staged by the script (empty for grid runs).
    controlUpdates: error ? {} : { ...env.controlUpdates },
    logs: env.logs,
    result: error ? null : formatValue(result),
    resultPresent: !error && result !== undefined,
    error,
  };
}
