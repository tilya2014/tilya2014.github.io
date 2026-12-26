/**
 * core/model.js
 *
 * The spreadsheet data model: a sparse map of cells plus row/column bounds.
 * All mutations happen through the exported functions so that structural
 * operations (insert/delete rows & columns) stay consistent.
 *
 * Cell shape: { value: string, style: { bold?, italic?, underline?, align? } }
 * No Vue imports — pure domain logic. Undo/redo lives in core/history.js
 * (snapshot-based), so this module only needs to perform mutations correctly.
 */

/** Default and allowed range for row/column sizes, in pixels. */
export const DEFAULT_COL_WIDTH = 100;
export const DEFAULT_ROW_HEIGHT = 24;
export const MIN_COL_WIDTH = 30;
export const MIN_ROW_HEIGHT = 16;
export const MAX_COL_WIDTH = 600;
export const MAX_ROW_HEIGHT = 300;

export function createSheet(rowCount = 50, colCount = 26) {
  return { rowCount, colCount, cells: {}, colWidths: [], rowHeights: [] };
}

/**
 * Custom row/column sizes live in SPARSE arrays on the sheet
 * (`colWidths`/`rowHeights`, indexed by row/col). An index without an
 * entry means "default size" — so the common case stores nothing.
 */
export const colWidth = (sheet, col) =>
  sheet.colWidths?.[col] ?? DEFAULT_COL_WIDTH;
export const rowHeight = (sheet, row) =>
  sheet.rowHeights?.[row] ?? DEFAULT_ROW_HEIGHT;

/** Clamp a candidate pixel size to the allowed range and round it. */
const clampSize = (px, min, max) =>
  Math.round(Math.min(max, Math.max(min, px)));

/**
 * Set a column width (clamped to MIN..MAX, rounded to whole pixels).
 * Returns true when the stored size actually changed.
 */
export function setColWidth(sheet, col, px) {
  if (!Number.isInteger(col) || col < 0 || col >= sheet.colCount) return false;
  const width = clampSize(px, MIN_COL_WIDTH, MAX_COL_WIDTH);
  if (colWidth(sheet, col) === width) return false;
  sheet.colWidths[col] = width;
  return true;
}

/** Set a row height — the row counterpart of setColWidth. */
export function setRowHeight(sheet, row, px) {
  if (!Number.isInteger(row) || row < 0 || row >= sheet.rowCount) return false;
  const height = clampSize(px, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT);
  if (rowHeight(sheet, row) === height) return false;
  sheet.rowHeights[row] = height;
  return true;
}

/** Move a row size from one index to another (used by structural shifts). */
function shiftRowHeight(sheet, from, to) {
  const h = sheet.rowHeights?.[from];
  if (h !== undefined) sheet.rowHeights[to] = h;
  else delete sheet.rowHeights[to];
}

/** Move a column size from one index to another. */
function shiftColWidth(sheet, from, to) {
  const w = sheet.colWidths?.[from];
  if (w !== undefined) sheet.colWidths[to] = w;
  else delete sheet.colWidths[to];
}

export const cellKey = (row, col) => `${row}:${col}`;

export const getCell = (sheet, row, col) => sheet.cells[cellKey(row, col)] ?? null;

export function setCell(sheet, row, col, cell) {
  sheet.cells[cellKey(row, col)] = cell;
}

export function removeCell(sheet, row, col) {
  delete sheet.cells[cellKey(row, col)];
}

/** Immutable copy of a cell (or null) so undo snapshots never alias live data. */
export const cloneCell = (cell) =>
  cell ? { value: cell.value, style: { ...cell.style } } : null;

/**
 * Sparse map of every cell that carries formatting: { "r:c": {...style} }.
 * Used to hand cell styles to scripts and to persist workbooks.
 */
export function stylesMapOf(sheet) {
  const map = {};
  for (const [key, cell] of Object.entries(sheet.cells)) {
    if (cell && Object.keys(cell.style ?? {}).length > 0) {
      map[key] = { ...cell.style };
    }
  }
  return map;
}

/* ------------------------------------------------------------------ */
/* Sparse cell rebuild                                                 */
/* ------------------------------------------------------------------ */

/** Split a "row:col" cell key into its numeric parts. */
function splitKey(key) {
  const sep = key.indexOf(':');
  return [Number(key.slice(0, sep)), Number(key.slice(sep + 1))];
}

/**
 * Rebuild sheet.cells in a single pass over the existing keys, re-mapping
 * each survivor through `map(row, col) -> [row, col] | null` (null drops
 * the cell). The map is sparse, so structural operations cost
 * O(non-empty cells) instead of O(rows x cols) — and the single
 * `cells` assignment is one reactive write instead of thousands.
 * Because the remap is atomic, survivors can keep their object identity:
 * every cell lands in exactly one new position.
 */
function remapCells(sheet, map) {
  const next = {};
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r, c] = splitKey(key);
    const out = map(r, c);
    if (out) next[cellKey(out[0], out[1])] = cell;
  }
  sheet.cells = next;
}

/* ------------------------------------------------------------------ */
/* Row operations                                                      */
/* ------------------------------------------------------------------ */

/**
 * Insert `count` empty rows at `index`, shifting existing rows down.
 * Custom row heights travel with their rows.
 */
export function insertRowsAt(sheet, index, count = 1) {
  sheet.rowCount += count;
  remapCells(sheet, (r, c) => (r >= index ? [r + count, c] : [r, c]));
  // Custom heights travel with their rows (shifted as one block).
  for (let r = sheet.rowCount - 1; r >= index + count; r--) {
    shiftRowHeight(sheet, r - count, r);
  }
  // The fresh rows always start at the default height.
  for (let r = index; r < index + count; r++) delete sheet.rowHeights[r];
}

/**
 * Clone rows `top`..`bottom` (inclusive) down: `count` new rows are inserted
 * directly after `bottom` and filled with copies of the source rows
 * (values and styles). Returns the number of rows cloned.
 */
export function cloneRows(sheet, top, bottom) {
  const count = bottom - top + 1;
  if (count <= 0) return 0;
  insertRowsAt(sheet, bottom + 1, count);
  // One sparse pass copies the band cells into their fresh home (the
  // destination rows were just cleared by insertRowsAt).
  const band = {};
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r, c] = splitKey(key);
    if (r >= top && r <= bottom) band[cellKey(r + count, c)] = cloneCell(cell);
  }
  Object.assign(sheet.cells, band);
  // Custom row heights are copied along with the row contents.
  for (let r = top; r <= bottom; r++) {
    const h = sheet.rowHeights[r];
    if (h !== undefined) sheet.rowHeights[r + count] = h;
  }
  return count;
}

/**
 * Clone the columns left..right into the columns directly to their left.
 * Column counterpart of cloneRows: the sources shift right by `count`, the
 * fresh clones occupy left..left+count-1 in the same relative order.
 * Returns the number of columns cloned.
 */
export function cloneCols(sheet, left, right) {
  const count = right - left + 1;
  if (count <= 0) return 0;
  insertColsAt(sheet, left, count);
  // Column counterpart of cloneRows: one sparse pass copies the band.
  const band = {};
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r, c] = splitKey(key);
    if (c >= left + count && c <= right + count) band[cellKey(r, c - count)] = cloneCell(cell);
  }
  Object.assign(sheet.cells, band);
  // Custom column widths are copied along with the column contents.
  for (let c = left + count; c <= right + count; c++) {
    const w = sheet.colWidths[c]; // source shifted right
    if (w !== undefined) sheet.colWidths[c - count] = w;
  }
  return count;
}

/**
 * Swap two equal-height bands of rows: rows aTop..aBottom exchange their
 * contents (values and styles) with rows bTop..bBottom. The grid size is
 * unchanged — this is the primitive behind Ctrl+Arrow row moves. Returns the
 * number of rows swapped, or 0 for mismatched/invalid bands.
 */
export function swapRows(sheet, aTop, aBottom, bTop, bBottom) {
  const count = aBottom - aTop + 1;
  if (count <= 0 || bBottom - bTop + 1 !== count) return 0;
  // One sparse pass gathers the cells of the affected rows.
  const byRow = collectByRow(sheet, (r) =>
    (r >= aTop && r <= aBottom) || (r >= bTop && r <= bBottom));
  for (let i = 0; i < count; i++) {
    const ra = aTop + i;
    const rb = bTop + i;
    if (ra === rb) continue;
    // Row heights travel with the rows.
    const hA = sheet.rowHeights[ra];
    const hB = sheet.rowHeights[rb];
    if (hA !== undefined) sheet.rowHeights[rb] = hA; else delete sheet.rowHeights[rb];
    if (hB !== undefined) sheet.rowHeights[ra] = hB; else delete sheet.rowHeights[ra];
    const ma = byRow.get(ra) ?? EMPTY_COLS;
    const mb = byRow.get(rb) ?? EMPTY_COLS;
    for (const c of new Set([...ma.keys(), ...mb.keys()])) {
      const cellA = ma.get(c);
      const cellB = mb.get(c);
      if (cellA) setCell(sheet, rb, c, cellA); else removeCell(sheet, rb, c);
      if (cellB) setCell(sheet, ra, c, cellB); else removeCell(sheet, ra, c);
    }
  }
  return count;
}

/** Shared empty column map (swap helpers avoid allocating per row). */
const EMPTY_COLS = new Map();

/**
 * Group the sheet's cells by row, keeping only rows for which `keep(row)`
 * is true. Returns Map<row, Map<col, cell>>; inner maps are the live cell
 * objects (callers move them, they never mutate them in place).
 */
function collectByRow(sheet, keep) {
  const byRow = new Map();
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r, c] = splitKey(key);
    if (!keep(r)) continue;
    let m = byRow.get(r);
    if (!m) byRow.set(r, (m = new Map()));
    m.set(c, cell);
  }
  return byRow;
}

/**
 * Swap two equal-width bands of columns — the column counterpart of
 * swapRows. Returns the number of columns swapped, or 0 for mismatched
 * or invalid bands.
 */
export function swapCols(sheet, aLeft, aRight, bLeft, bRight) {
  const count = aRight - aLeft + 1;
  if (count <= 0 || bRight - bLeft + 1 !== count) return 0;
  // One sparse pass gathers the cells of the affected columns.
  const byCol = new Map();
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r, c] = splitKey(key);
    if (!((c >= aLeft && c <= aRight) || (c >= bLeft && c <= bRight))) continue;
    let m = byCol.get(c);
    if (!m) byCol.set(c, (m = []));
    m.push([r, cell]);
  }
  for (let i = 0; i < count; i++) {
    const ca = aLeft + i;
    const cb = bLeft + i;
    if (ca === cb) continue;
    // Column widths travel with the columns.
    const wA = sheet.colWidths[ca];
    const wB = sheet.colWidths[cb];
    if (wA !== undefined) sheet.colWidths[cb] = wA; else delete sheet.colWidths[cb];
    if (wB !== undefined) sheet.colWidths[ca] = wB; else delete sheet.colWidths[ca];
    const mA = byCol.get(ca) ?? [];
    const mB = byCol.get(cb) ?? [];
    for (const [r, cellA] of mA) { setCell(sheet, r, cb, cellA); }
    for (const [r, cellB] of mB) { setCell(sheet, r, ca, cellB); }
    // Clear positions that had no cell in the source column.
    const rowsA = new Set(mA.map(([r]) => r));
    const rowsB = new Set(mB.map(([r]) => r));
    for (const r of rowsB) if (!rowsA.has(r)) removeCell(sheet, r, cb);
    for (const r of rowsA) if (!rowsB.has(r)) removeCell(sheet, r, ca);
  }
  return count;
}

/**
 * Move a band of rows by ONE row in `dir` (-1 up, +1 down): the band shifts
 * into the neighbouring row's slot and the blocking row wraps around to the
 * band's opposite end, so nothing is overwritten. Cell objects and row
 * heights travel with their row. Returns true when the rotation happened,
 * false for an invalid band/direction or when the wrap row falls off the
 * grid (callers usually pre-check the edge).
 */
export function rotateRows(sheet, top, bottom, dir) {
  const count = bottom - top + 1;
  if (count <= 0 || (dir !== -1 && dir !== 1)) return false;
  const wrap = dir === -1 ? top - 1 : bottom + 1; // blocking row
  if (wrap < 0 || wrap >= sheet.rowCount) return false; // must exist in-grid
  const from = dir === -1 ? wrap : top;
  const spanEnd = dir === -1 ? bottom : wrap;
  // One sparse pass gathers every cell of the spanned rows.
  const byRow = collectByRow(sheet, (r) => r >= from && r <= spanEnd);
  const rows = [];
  for (let r = from; r <= spanEnd; r++) {
    rows.push({ cells: byRow.get(r) ?? EMPTY_COLS, h: sheet.rowHeights[r] });
  }
  const len = rows.length;
  for (let i = 0; i < len; i++) {
    // Shift content one slot in `dir`; the far edge receives the wrap row.
    const src = rows[(i + (dir === -1 ? 1 : len - 1)) % len];
    const r = from + i;
    const old = byRow.get(r);
    if (old) for (const c of old.keys()) removeCell(sheet, r, c);
    for (const [c, cell] of src.cells) setCell(sheet, r, c, cell);
    if (src.h !== undefined) sheet.rowHeights[r] = src.h;
    else delete sheet.rowHeights[r];
  }
  return true;
}

/**
 * Move a band of columns by ONE column in `dir` (-1 left, +1 right) — the
 * column counterpart of rotateRows. Returns true on success, false for an
 * invalid band/direction or when the wrap column falls off the grid.
 */
export function rotateCols(sheet, left, right, dir) {
  const count = right - left + 1;
  if (count <= 0 || (dir !== -1 && dir !== 1)) return false;
  const wrap = dir === -1 ? left - 1 : right + 1; // blocking column
  if (wrap < 0 || wrap >= sheet.colCount) return false; // must exist in-grid
  const from = dir === -1 ? wrap : left;
  const spanEnd = dir === -1 ? right : wrap;
  // One sparse pass gathers every cell of the spanned columns.
  const byCol = new Map();
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r, c] = splitKey(key);
    if (c < from || c > spanEnd) continue;
    let m = byCol.get(c);
    if (!m) byCol.set(c, (m = []));
    m.push([r, cell]);
  }
  const cols = [];
  for (let c = from; c <= spanEnd; c++) {
    cols.push({ cells: byCol.get(c) ?? [], w: sheet.colWidths[c] });
  }
  const len = cols.length;
  for (let i = 0; i < len; i++) {
    const src = cols[(i + (dir === -1 ? 1 : len - 1)) % len];
    const c = from + i;
    // Clear the destination column, then stamp the source column's cells.
    for (const [r] of byCol.get(c) ?? []) removeCell(sheet, r, c);
    for (const [r, cell] of src.cells) setCell(sheet, r, c, cell);
    if (src.w !== undefined) sheet.colWidths[c] = src.w;
    else delete sheet.colWidths[c];
  }
  return true;
}

/**
 * Delete `count` rows starting at `index`.
 * Returns a record of the removed cells (needed to undo the operation).
 */
export function deleteRows(sheet, index, count = 1) {
  const last = Math.min(index + count, sheet.rowCount);
  // Gather the removed cells in one sparse pass, grouped per source row
  // (columns ascending) so the undo records keep their old shape.
  const perRow = [];
  for (let r = index; r < last; r++) perRow.push({ index, cells: [] });
  const next = {};
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r, c] = splitKey(key);
    if (r >= index && r < last) perRow[r - index].cells.push({ col: c, cell });
    else next[cellKey(r >= last ? r - count : r, c)] = cell;
  }
  sheet.cells = next;
  const removed = perRow;
  for (const rec of removed) rec.cells.sort((x, y) => x.col - y.col);
  // Custom heights shift up as one block; the trailing rows are cleared.
  for (let r = index; r < sheet.rowCount - count; r++) {
    const h = sheet.rowHeights[r + count];
    if (h !== undefined) sheet.rowHeights[r] = h; else delete sheet.rowHeights[r];
  }
  for (let r = Math.max(sheet.rowCount - count, 0); r < sheet.rowCount; r++) {
    delete sheet.rowHeights[r];
  }
  sheet.rowCount -= count;
  return removed;
}

/* ------------------------------------------------------------------ */
/* Column operations (mirror of the row operations)                    */
/* ------------------------------------------------------------------ */

/** Insert `count` columns at `index`; custom widths travel with their columns. */
export function insertColsAt(sheet, index, count = 1) {
  sheet.colCount += count;
  remapCells(sheet, (r, c) => (c >= index ? [r, c + count] : [r, c]));
  // Custom widths travel with their columns (shifted as one block).
  for (let c = sheet.colCount - 1; c >= index + count; c--) {
    shiftColWidth(sheet, c - count, c);
  }
  // The fresh columns always start at the default width.
  for (let c = index; c < index + count; c++) delete sheet.colWidths[c];
}

export function deleteCols(sheet, index, count = 1) {
  const last = Math.min(index + count, sheet.colCount);
  // Gather the removed cells in one sparse pass, grouped per source
  // column (rows ascending) so the undo records keep their old shape.
  const perCol = [];
  for (let c = index; c < last; c++) perCol.push({ index, cells: [] });
  const next = {};
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const [r, c] = splitKey(key);
    if (c >= index && c < last) perCol[c - index].cells.push({ row: r, cell });
    else next[cellKey(r, c >= last ? c - count : c)] = cell;
  }
  sheet.cells = next;
  const removed = perCol;
  for (const rec of removed) rec.cells.sort((x, y) => x.row - y.row);
  for (let c = index; c < sheet.colCount - count; c++) {
    const w = sheet.colWidths[c + count];
    if (w !== undefined) sheet.colWidths[c] = w; else delete sheet.colWidths[c];
  }
  for (let c = Math.max(sheet.colCount - count, 0); c < sheet.colCount; c++) {
    delete sheet.colWidths[c];
  }
  sheet.colCount -= count;
  return removed;
}
