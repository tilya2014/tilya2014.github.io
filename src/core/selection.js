/**
 * core/selection.js
 *
 * Pure selection logic: an anchor + focus pair defines the selected range.
 * No Vue imports.
 */

export function createSelection(row = 0, col = 0) {
  return { anchor: { row, col }, focus: { row, col } };
}

/** Normalise anchor/focus into a top/left/bottom/right range. */
export function selectionRange(selection) {
  return {
    top: Math.min(selection.anchor.row, selection.focus.row),
    left: Math.min(selection.anchor.col, selection.focus.col),
    bottom: Math.max(selection.anchor.row, selection.focus.row),
    right: Math.max(selection.anchor.col, selection.focus.col),
  };
}

export function isCellInRange(range, row, col) {
  return (
    row >= range.top && row <= range.bottom &&
    col >= range.left && col <= range.right
  );
}

export const clampRow = (row, rowCount) => Math.max(0, Math.min(row, rowCount - 1));
export const clampCol = (col, colCount) => Math.max(0, Math.min(col, colCount - 1));
