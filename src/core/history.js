/**
 * core/history.js
 *
 * Undo/redo implemented as bounded snapshots of the whole workbook state
 * (every sheet plus the active sheet id), so sheet-level operations
 * (add/rename/delete/move) are undoable for free.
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
import { cloneWorkbook } from './workbook.js';

export function createHistory(limit = 100) {
  return { past: [], future: [], limit };
}

/** Record the current workbook state BEFORE a mutation; clears the redo branch. */
export function pushHistory(history, book) {
  history.past.push(cloneWorkbook(book));
  if (history.past.length > history.limit) history.past.shift();
  history.future.length = 0;
}

export const canUndo = (history) => history.past.length > 0;
export const canRedo = (history) => history.future.length > 0;

/**
 * Pop the previous snapshot so the caller can restore it, and remember the
 * current state for redo. Returns null when there is nothing to undo.
 */
export function takeUndo(history, book) {
  if (!history.past.length) return null;
  history.future.push(cloneWorkbook(book));
  return history.past.pop();
}

/** Inverse of takeUndo. Returns null when there is nothing to redo. */
export function takeRedo(history, book) {
  if (!history.future.length) return null;
  history.past.push(cloneWorkbook(book));
  return history.future.pop();
}

/**
 * Restore a snapshot into the live workbook object (mutates in place so Vue
 * reactivity keeps working). The snapshot is no longer referenced by the
 * history stacks after a take*() call, so handing over its sheets array is
 * safe — later mutations will never touch a stored snapshot.
 */
export function applySnapshot(book, snapshot) {
  book.sheets = snapshot.sheets;
  book.activeId = snapshot.activeId;
}
