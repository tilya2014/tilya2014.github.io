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

export function createSheet(rowCount = 50, colCount = 26) {
  return { rowCount, colCount, cells: {} };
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

/* ------------------------------------------------------------------ */
/* Row operations                                                      */
/* ------------------------------------------------------------------ */

/** Insert `count` empty rows at `index`, shifting existing rows down. */
export function insertRowsAt(sheet, index, count = 1) {
  for (let i = 0; i < count; i++) {
    sheet.rowCount += 1;
    for (let r = sheet.rowCount - 1; r >= index + 1; r--) {
      for (let c = 0; c < sheet.colCount; c++) {
        const src = getCell(sheet, r - 1, c);
        if (src) setCell(sheet, r, c, cloneCell(src));
        else removeCell(sheet, r, c);
      }
    }
    for (let c = 0; c < sheet.colCount; c++) removeCell(sheet, index, c);
  }
}

/**
 * Delete `count` rows starting at `index`.
 * Returns a record of the removed cells (needed to undo the operation).
 */
export function deleteRows(sheet, index, count = 1) {
  const removed = [];
  for (let i = 0; i < count; i++) {
    const cells = [];
    for (let c = 0; c < sheet.colCount; c++) {
      const cell = getCell(sheet, index, c);
      if (cell) cells.push({ col: c, cell });
      removeCell(sheet, index, c);
    }
    removed.push({ index, cells });
    for (let r = index; r < sheet.rowCount - 1; r++) {
      for (let c = 0; c < sheet.colCount; c++) {
        const src = getCell(sheet, r + 1, c);
        if (src) setCell(sheet, r, c, cloneCell(src));
        else removeCell(sheet, r, c);
      }
    }
    sheet.rowCount -= 1;
    // Clear the now-out-of-bounds last row so no stale cells linger.
    for (let c = 0; c < sheet.colCount; c++) removeCell(sheet, sheet.rowCount, c);
  }
  return removed;
}

/* ------------------------------------------------------------------ */
/* Column operations (mirror of the row operations)                    */
/* ------------------------------------------------------------------ */

export function insertColsAt(sheet, index, count = 1) {
  for (let i = 0; i < count; i++) {
    sheet.colCount += 1;
    for (let c = sheet.colCount - 1; c >= index + 1; c--) {
      for (let r = 0; r < sheet.rowCount; r++) {
        const src = getCell(sheet, r, c - 1);
        if (src) setCell(sheet, r, c, cloneCell(src));
        else removeCell(sheet, r, c);
      }
    }
    for (let r = 0; r < sheet.rowCount; r++) removeCell(sheet, r, index);
  }
}

export function deleteCols(sheet, index, count = 1) {
  const removed = [];
  for (let i = 0; i < count; i++) {
    const cells = [];
    for (let r = 0; r < sheet.rowCount; r++) {
      const cell = getCell(sheet, r, index);
      if (cell) cells.push({ row: r, cell });
      removeCell(sheet, r, index);
    }
    removed.push({ index, cells });
    for (let c = index; c < sheet.colCount - 1; c++) {
      for (let r = 0; r < sheet.rowCount; r++) {
        const src = getCell(sheet, r, c + 1);
        if (src) setCell(sheet, r, c, cloneCell(src));
        else removeCell(sheet, r, c);
      }
    }
    sheet.colCount -= 1;
    // Clear the now-out-of-bounds last column so no stale cells linger.
    for (let r = 0; r < sheet.rowCount; r++) removeCell(sheet, r, sheet.colCount);
  }
  return removed;
}
