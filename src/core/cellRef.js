/**
 * core/cellRef.js
 *
 * Pure helpers to translate between numeric cell coordinates (0-based,
 * internally) and human-friendly spreadsheet labels ("A1", "BC23").
 * No Vue imports — this module must stay framework-agnostic.
 */

/** Convert a 0-based column index to its letter label: 0 -> "A", 27 -> "AB". */
export function colToLabel(index) {
  let label = '';
  let n = index;
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

/** Convert 0-based row/col to a cell label, e.g. (1, 2) -> "C2". */
export function cellToLabel(row, col) {
  return `${colToLabel(col)}${row + 1}`;
}

/**
 * Build the A1-style label for a rectangular range of 0-based coords:
 * a single cell becomes "B12", anything wider becomes "A1:C10".
 * Coordinates are normalised, so reversed corners are safe.
 */
export function rangeToRefLabel(top, left, bottom, right) {
  const t = Math.min(top, bottom);
  const b = Math.max(top, bottom);
  const l = Math.min(left, right);
  const r = Math.max(left, right);
  const start = cellToLabel(t, l);
  const end = cellToLabel(b, r);
  return start === end ? start : `${start}:${end}`;
}

/**
 * Parse a label like "B3" into 0-based coordinates { row: 2, col: 1 }.
 * Returns null when the string is not a valid reference.
 */
export function parseCellRef(ref) {
  const match = /^([A-Za-z]+)(\d+)$/.exec(String(ref).trim());
  if (!match) return null;
  const col = [...match[1].toUpperCase()]
    .reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
  const row = parseInt(match[2], 10) - 1;
  if (row < 0 || col < 0) return null;
  return { row, col };
}

/**
 * Parse a range label like "B3" or "B3:D10" into 0-based
 * { top, left, bottom, right }. Returns null when invalid.
 */
export function parseRangeRef(ref) {
  const text = String(ref ?? '').trim().toUpperCase().replace(/\$/g, '');
  const parts = text.split(':');
  if (parts.length > 2) return null;
  const start = parseCellRef(parts[0]);
  if (!start) return null;
  if (parts.length === 1) return { top: start.row, left: start.col, bottom: start.row, right: start.col };
  const end = parseCellRef(parts[1]);
  if (!end) return null;
  return {
    top: Math.min(start.row, end.row),
    left: Math.min(start.col, end.col),
    bottom: Math.max(start.row, end.row),
    right: Math.max(start.col, end.col),
  };
}
