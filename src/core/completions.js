/**
 * completions.js
 *
 * Vocabulary + matching for the script editor's autocomplete popup.
 * Pure and DOM-free so it can be unit tested with `node --test`.
 *
 * A candidate is:
 *   { label, kind, insertText, detail }
 *   - label      what the popup shows
 *   - kind       "api" | "range" | "util" | "global" | "keyword" (drives the badge)
 *   - insertText what lands in the editor when accepted
 *   - detail     one-line tooltip shown on the right of the row
 *
 * `completionsFor(source, caret)` extracts the identifier token being
 * typed before the caret (dot-aware: `range.set|` matches the segment
 * after the last dot, so it finds setStyle/setValues/...) and ranks
 * candidates: case-insensitive prefix matches first, then substring
 * hits, then qualified-prefix hits ("range.set" for "set"). At most
 * MAX_SUGGESTIONS are returned.
 */

const MAX_SUGGESTIONS = 8;

/** Minimum typed characters before the popup appears (Ctrl+Space bypasses). */
export const MIN_TRIGGER_CHARS = 2;

/** Labels whose insertion should carry call parens (functions). */
const CALLABLE = new Set([
  'sheet.getValue', 'sheet.setValue', 'sheet.getRange', 'sheet.getData',
  'sheet.getDataRange', 'sheet.setData', 'workbook.getSheet',
  'range.getValues', 'range.setValues', 'range.getStyle', 'range.getStyles',
  'range.setStyle', 'range.setBackgroundColor', 'range.setFontColor',
  'range.setBold', 'range.setItalic', 'range.setUnderline', 'range.setAlign',
  'range.setHyperlink', 'range.clearHyperlink',
  'sum', 'average', 'avg', 'min', 'max', 'count', 'median', 'find',
  'indexOf', 'includes', 'unique', 'flatten',
  'console.log', 'console.warn', 'console.error',
]);

function api(label, detail) {
  return { label, kind: 'api', insertText: CALLABLE.has(label) ? label + '()' : label, detail };
}

export const COMPLETIONS = [
  // --- sheet (active, writable) -------------------------------------
  api('sheet', 'the active sheet, writable'),
  api('sheet.getValue', 'read a cell: getValue("B2") or getValue(row, col)'),
  api('sheet.setValue', 'write a cell: setValue("B2", v) or setValue(row, col, v)'),
  api('sheet.getRange', 'a Range: getRange("A1:C3") or getRange(row, col, numRows, numCols)'),
  api('sheet.getData', '2D array of the used range'),
  api('sheet.getDataRange', 'the used range as a Range'),
  api('sheet.setData', 'write the grid back: setData(2D array)'),
  api('sheet.numRows', 'row count of the sheet'),
  api('sheet.numCols', 'column count of the sheet'),
  api('sheet.selection', 'the user selection: { row, col, numRows, numCols }'),

  // --- Range methods (suggested mainly after a dot) ------------------
  api('range.getValues', '2D array of the range'),
  api('range.setValues', 'write a 2D array into the range'),
  api('range.getStyle', 'style of one cell: getStyle(row, col)'),
  api('range.getStyles', 'styles of the whole range'),
  api('range.setStyle', 'apply { bold, italic, underline, align, bg, color, link }'),
  api('range.setHyperlink', 'link a cell: setHyperlink("https://…" or "#Sheet1!A1")'),
  api('range.clearHyperlink', 'remove the hyperlink from the range'),
  api('range.setBackgroundColor', 'fill color, e.g. setBackgroundColor("#ffee00")'),
  api('range.setFontColor', 'text color, e.g. setFontColor("#dc2626")'),
  api('range.setBold', 'toggle bold: setBold() / setBold(false)'),
  api('range.setItalic', 'toggle italic: setItalic() / setItalic(false)'),
  api('range.setUnderline', 'toggle underline'),
  api('range.setAlign', 'align: "left" | "center" | "right"'),
  api('range.label', 'e.g. "A1:C3"'),
  api('range.numRows', 'rows in the range'),
  api('range.numCols', 'columns in the range'),

  // --- workbook (read-only) ------------------------------------------
  api('workbook', 'read access to every sheet'),
  api('workbook.names', 'array of all sheet names'),
  api('workbook.activeName', 'name of the active sheet'),
  api('workbook.getSheet', 'read-only sheet by name or index'),

  // --- dashboard controls (button scripts) -----------------------------
  api('controls', 'dashboard control values; writes stage for the widgets'),

  // --- utility functions ----------------------------------------------
  api('sum', 'sum of all numeric args (arrays flattened)'),
  api('average', 'mean of all numeric args'),
  api('avg', 'alias of average()'),
  api('min', 'smallest numeric value'),
  api('max', 'largest numeric value'),
  api('count', 'count of numeric values'),
  api('median', 'median of numeric values'),
  api('find', 'first item equal to value, or undefined'),
  api('indexOf', 'index of value, or -1'),
  api('includes', 'true if the container holds value'),
  api('unique', 'array without duplicates'),
  api('flatten', 'flatten nested arrays one level'),

  // --- console + common globals ---------------------------------------
  api('console.log', 'print to the script output panel'),
  api('console.warn', 'print a warning line'),
  api('console.error', 'print an error line'),
  api('Math', 'Math.round(x) · Math.abs(x) · Math.max(...) · Math.PI ...'),
  api('JSON', 'JSON.parse(text) · JSON.stringify(value)'),
  api('Object', 'Object.keys(obj) · Object.values(obj) · Object.entries(obj)'),
  api('Array', 'Array.isArray(x) · Array.from(iterable)'),
  api('Number', 'coerce to number'),
  api('String', 'coerce to string'),
  api('Date', 'new Date(...)'),

  // --- keywords ---------------------------------------------------------
  ...['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for',
      'while', 'do', 'of', 'in', 'new', 'typeof', 'instanceof', 'true',
      'false', 'null', 'undefined', 'try', 'catch', 'finally', 'throw',
      'switch', 'case', 'default', 'break', 'continue', 'this', 'class',
      'async', 'await'].map((kw) => ({
        label: kw, kind: 'keyword', insertText: kw, detail: '',
      })),
];

/**
 * The token being typed immediately before `caret` in `source`:
 * an identifier possibly preceded by `object.` parts. Returns the
 * match start offset and the whole token ("" when the caret is not
 * inside an identifier).
 */
export function tokenBefore(source, caret) {
  const text = source.slice(0, caret);
  const match = text.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/);
  if (!match) return { start: caret, token: '', segment: '' };
  const token = match[0];
  const dot = token.lastIndexOf('.');
  return {
    start: caret - token.length,
    token,
    segment: token.slice(dot + 1), // part after the last dot
  };
}

/** Rank candidates against a typed segment; "" matches everything. */
export function completionsFor(source, caret, { force = false } = {}) {
  const { start, token, segment } = tokenBefore(source, caret);
  const typed = segment.toLowerCase();
  if (!force && typed.length < MIN_TRIGGER_CHARS) return [];

  // When the token already contains dots (`range.set|`), the typed
  // receiver ("range") boosts same-receiver candidates.
  const dot = token.lastIndexOf('.');
  const receiver = dot === -1 ? '' : token.slice(0, dot).toLowerCase();

  const scored = [];
  for (const item of COMPLETIONS) {
    // Match on the label's LAST segment, but let earlier segments
    // (e.g. "range.", "sheet.") produce qualified-prefix hits.
    const lastDot = item.label.lastIndexOf('.');
    const name = item.label.slice(lastDot + 1).toLowerCase();
    const full = item.label.toLowerCase();

    let score;
    if (name.startsWith(typed)) score = 0;          // direct prefix
    else if (name.includes(typed)) score = 1;       // substring
    else if (full.startsWith(typed + '.') || full === typed) score = 2;
    else continue;
    if (receiver && full.startsWith(receiver + '.')) score -= 1;
    scored.push({ score, item });
  }

  scored.sort((a, b) =>
    a.score - b.score
    || a.item.label.length - b.item.label.length
    || a.item.label.localeCompare(b.item.label));

  return scored.slice(0, MAX_SUGGESTIONS).map((s) => s.item);
}

export { MAX_SUGGESTIONS };
