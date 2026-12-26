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
  // One sparse pass: group existing cells by row so export cost scales
  // with the number of cells, not the grid dimensions (empty rows/columns
  // still need their separators, but they cost O(1) per empty row).
  const byRow = new Map();
  let maxRow = -1;
  let maxCol = -1;
  for (const key of Object.keys(sheet.cells)) {
    const sep = key.indexOf(':');
    const r = Number(key.slice(0, sep));
    const c = Number(key.slice(sep + 1));
    if (r > maxRow) maxRow = r;
    if (c > maxCol) maxCol = c;
    const row = byRow.get(r);
    if (row) row[c] = sheet.cells[key];
    else byRow.set(r, { [c]: sheet.cells[key] });
  }
  if (maxRow < 0 || maxCol < 0) return ''; // empty sheet

  const lines = [];
  for (let r = 0; r <= maxRow; r++) {
    const row = byRow.get(r);
    const out = new Array(maxCol + 1);
    for (let c = 0; c <= maxCol; c++) {
      const cell = row ? row[c] : undefined;
      out[c] = csvField(cell ? cell.value : '');
    }
    lines.push(out.join(','));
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
  const n = src.length;
  let i = 0;

  // Slice-based scan: indexOf jumps straight to the next structural
  // character instead of appending one character at a time, which keeps
  // multi-megabyte imports fast (string += per char is quadratic-ish).
  while (i < n) {
    if (inQuotes) {
      // Copy the run of text up to the next quote in one slice.
      const q = src.indexOf('"', i);
      if (q === -1) { field += src.slice(i); i = n; }        // unterminated quote
      else if (src[q + 1] === '"') { field += src.slice(i, q) + '"'; i = q + 2; } // escaped quote
      else { field += src.slice(i, q); inQuotes = false; i = q + 1; }              // end of field
      continue;
    }

    // Outside quotes: find the nearest structural character ahead —
    // delimiter, line break, or (at a field start) an opening quote.
    let d = -1;
    let ch = '';
    let isQuote = false;
    const candidates = [
      src.indexOf(',', i),
      src.indexOf('\n', i),
      src.indexOf('\r', i),
    ];
    for (const k of candidates) if (k >= 0 && (d === -1 || k < d)) d = k;
    if (field === '' && !fieldWasQuoted) {
      const q = src.indexOf('"', i);
      if (q >= 0 && (d === -1 || q < d)) { d = q; isQuote = true; }
    }
    field += src.slice(i, d === -1 ? n : d);
    if (d === -1) { i = n; break; }

    if (isQuote) {
      inQuotes = true; fieldWasQuoted = true; i = d + 1;
    } else if (src[d] === ',') {
      row.push(field); field = ''; fieldWasQuoted = false; i = d + 1;
    } else {
      row.push(field); field = ''; fieldWasQuoted = false;
      rows.push(row); row = [];
      i = src[d] === '\r' && src[d + 1] === '\n' ? d + 2 : d + 1; // CRLF
    }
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
