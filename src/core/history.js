/**
 * core/history.js
 *
 * Undo/redo implemented as bounded snapshots of the whole sheet state.
 *
 * Why snapshots instead of a command stack?
 *  - Structural operations (insert/delete row & column) shift many cells at
 *    once; a snapshot is trivially correct where hand-written inverse
 *    operations are easy to get subtly wrong.
 *  - The grid is small-to-medium, so the memory cost is negligible.
 *
 * All snapshots are deep clones, so later mutations can never corrupt them.
 * No Vue imports.
 */

export function createHistory(limit = 100) {
  return { past: [], future: [], limit };
}

/** Deep-clone a sheet into a plain snapshot object. */
export function cloneSheet(sheet) {
  const cells = {};
  for (const key of Object.keys(sheet.cells)) {
    const c = sheet.cells[key];
    cells[key] = { value: c.value, style: { ...c.style } };
  }
  return { rowCount: sheet.rowCount, colCount: sheet.colCount, cells };
}

/** Record the current state BEFORE a mutation; clears the redo branch. */
export function pushHistory(history, sheet) {
  history.past.push(cloneSheet(sheet));
  if (history.past.length > history.limit) history.past.shift();
  history.future.length = 0;
}

export const canUndo = (history) => history.past.length > 0;
export const canRedo = (history) => history.future.length > 0;

/**
 * Pop the previous snapshot so the caller can restore it, and remember the
 * current state for redo. Returns null when there is nothing to undo.
 */
export function takeUndo(history, sheet) {
  if (!history.past.length) return null;
  history.future.push(cloneSheet(sheet));
  return history.past.pop();
}

/** Inverse of takeUndo. Returns null when there is nothing to redo. */
export function takeRedo(history, sheet) {
  if (!history.future.length) return null;
  history.past.push(cloneSheet(sheet));
  return history.future.pop();
}

/**
 * Restore a snapshot into the live sheet object (mutates in place so Vue
 * reactivity keeps working). The snapshot is no longer referenced by the
 * history stacks after a take*() call, so handing over its cells object is
 * safe — later mutations will never touch a stored snapshot.
 */
export function applySnapshot(sheet, snapshot) {
  sheet.rowCount = snapshot.rowCount;
  sheet.colCount = snapshot.colCount;
  sheet.cells = snapshot.cells;
}
