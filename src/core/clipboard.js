/**
 * core/clipboard.js
 *
 * Plain-text (TSV) serialization for copy / cut / paste.
 * No formulas by design: cell values are always strings.
 * No Vue imports.
 */
import { getCell } from './model.js';

/** Serialize the rectangular range to TSV (tabs between cols, \n between rows). */
export function rangeToTsv(sheet, range) {
  const lines = [];
  for (let r = range.top; r <= range.bottom; r++) {
    const row = [];
    for (let c = range.left; c <= range.right; c++) {
      const cell = getCell(sheet, r, c);
      row.push(cell ? cell.value : '');
    }
    lines.push(row.join('\t'));
  }
  return lines.join('\n');
}

/**
 * Parse pasted TSV text into a rectangular array of strings.
 * A single trailing newline is dropped so copying a block and pasting it
 * back does not add a spurious empty row.
 */
export function parseTsv(text) {
  const normalized = String(text).replace(/\r\n?/g, '\n');
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed.split('\n').map((line) => line.split('\t'));
}
