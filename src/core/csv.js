/**
 * core/csv.js
 *
 * CSV serialization and parsing (RFC 4180 flavour).
 * No formulas by design: every cell value is a plain string.
 * No Vue imports — pure domain logic, like the rest of core/.
 *
 * Parser rules implemented:
 *  - comma-separated fields; CRLF, LF and CR all end a record
 *  - a field may be quoted; "" inside quotes is a literal quote
 *  - quoted fields may contain commas and newlines
 *  - a UTF-8 BOM is stripped on input
 */
import { getCell } from './model.js';

/* ------------------------------------------------------------------ */
/* Serialize                                                           */
/* ------------------------------------------------------------------ */

/** Escape one field per RFC 4180 (quote only when necessary). */
export function csvField(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Serialize the sheet to CSV text (CRLF line endings, as the RFC prescribes).
 * Only the used region is written: trailing empty rows/columns are trimmed.
 */
export function sheetToCsv(sheet) {
  let maxRow = -1;
  let maxCol = -1;
  for (const key of Object.keys(sheet.cells)) {
    const r = Number(key.slice(0, key.indexOf(':')));
    const c = Number(key.slice(key.indexOf(':') + 1));
    if (r > maxRow) maxRow = r;
    if (c > maxCol) maxCol = c;
  }
  if (maxRow < 0 || maxCol < 0) return ''; // empty sheet

  const lines = [];
  for (let r = 0; r <= maxRow; r++) {
    const row = [];
    for (let c = 0; c <= maxCol; c++) {
      const cell = getCell(sheet, r, c);
      row.push(csvField(cell ? cell.value : ''));
    }
    lines.push(row.join(','));
  }
  return lines.join('\r\n');
}

/* ------------------------------------------------------------------ */
/* Parse                                                               */
/* ------------------------------------------------------------------ */

/**
 * Parse CSV text into a rectangular array of strings.
 * All rows are padded to the widest row so the result is always a grid.
 */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, ''); // strip BOM
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let fieldWasQuoted = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; }   // escaped quote
        else { inQuotes = false; i += 1; }                    // end of field
      } else { field += ch; i += 1; }
    } else if (ch === '"' && field === '' && !fieldWasQuoted) {
      inQuotes = true; fieldWasQuoted = true; i += 1;
    } else if (ch === ',') {
      row.push(field); field = ''; fieldWasQuoted = false; i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field); field = ''; fieldWasQuoted = false;
      rows.push(row); row = [];
      if (ch === '\r' && src[i + 1] === '\n') i += 1;       // CRLF
      i += 1;
    } else { field += ch; fieldWasQuoted = false; i += 1; }
  }
  // Flush the last record unless the file simply ended with a newline.
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }

  // Drop trailing all-empty rows so files ending with blank lines do not
  // import phantom rows (blank lines between data still survive).
  while (rows.length > 0 && rows[rows.length - 1].every((f) => f === '')) rows.pop();

  // Pad every row to the widest one so callers get a rectangular grid.
  let width = 0;
  for (const r of rows) width = Math.max(width, r.length);
  for (const r of rows) while (r.length < width) r.push('');
  return rows;
}
