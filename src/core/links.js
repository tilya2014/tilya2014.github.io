/**
 * Hyperlink support: validation, auto-detection and internal-target
 * parsing. Pure functions — no Vue, no DOM.
 *
 * A link lives in `cell.style.link` as a plain string, so it flows
 * through the same pipeline as every other style property (scripts,
 * undo, persistence) with zero special-casing.
 *
 * Accepted targets:
 *   - External:  "https://example.com", "http://…", "mailto:a@b.c"
 *   - Internal:  hash anchors resolved inside the workbook:
 *       "#A1"             cell on the current sheet
 *       "#A1:B5"          range (jumps to the top-left cell)
 *       "#Sheet1!A1"      cell on another sheet
 *       "#'Sheet 2'!C7"   quoted name (any characters except ! and ')
 *       "#Sheet1"         top-left cell of another sheet
 */

import { parseCellRef } from './cellRef.js';

/** Scheme-prefixed external targets. */
const EXTERNAL_RE = /^(?:https?:\/\/|mailto:)\S+$/i;

/**
 * Validate a link argument for scripts and UI actions: null/undefined/''
 * clears it; anything else must be a scheme-prefixed URL or a '#' anchor.
 * Returns the trimmed string or null. Throws TypeError otherwise.
 */
export function normalizeLink(value, what = 'link') {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') {
    throw new TypeError(`Invalid ${what}: ${JSON.stringify(value)}. Use a string or null.`);
  }
  const href = value.trim();
  if (href === '') return null;
  if (EXTERNAL_RE.test(href) || href.startsWith('#')) return href;
  throw new TypeError(
    `Invalid ${what}: ${JSON.stringify(value)}. Use "https://…", "mailto:…" or an ` +
    `internal anchor like "#Sheet1!A1" (or null to clear).`,
  );
}

/** True for scheme-prefixed external targets (opened in the browser). */
export const isExternalLink = (href) =>
  typeof href === 'string' && EXTERNAL_RE.test(href);

/**
 * Auto-detect a link inside typed/pasted text. Returns the normalized
 * href, or null when the text is not a link. Only unambiguous, complete
 * matches count: the whole (trimmed) text must be a URL or an anchor —
 * text merely CONTAINING a URL stays plain.
 */
export function detectLink(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (t === '') return null;
  if (EXTERNAL_RE.test(t)) return t;
  if (t.startsWith('#') && parseInternalRef(t) !== null) return t;
  return null;
}

/* ------------------------------------------------------------------ */
/* Internal anchors                                                     */
/* ------------------------------------------------------------------ */

/** "Sheet1!A1" / "'Sheet 2'!B3:C4" / "A1" / "'Odd Name'" */
const INTERNAL_RE = /^(?:(?:([^!']*)|'((?:[^!']|\')+)')!)?([A-Za-z]+\d+)(?::([A-Za-z]+\d+))?$/;

/**
 * Parse an internal anchor (WITHOUT the leading '#') into a jump target:
 *   { sheetName: string|null, row, col, bottomRow, rightCol }
 * `sheetName` is null when the anchor has no sheet part (current sheet).
 * Rows/cols are 0-based; ranges carry their bottom-right corner.
 * Returns null for anything malformed.
 */
export function parseInternalAnchor(anchor) {
  const m = INTERNAL_RE.exec(String(anchor).trim());
  if (!m) return null;
  let sheetName = (m[1] ?? m[2] ?? '').trim() === '' ? null : (m[1] ?? m[2]);
  let start = parseCellRef(m[3].toUpperCase());
  let end = m[4] ? parseCellRef(m[4].toUpperCase()) : start;
  if (!start || !end) return null;
  // A bare token like "Sheet1" is ambiguous: it also parses as a cell
  // ref. Cell labels never exceed 3 letters (XFD = last column), so a
  // longer letter prefix means the token names a SHEET, not a cell.
  const bare = sheetName === null && !m[4] && /^([A-Za-z]+)\d+$/.exec(m[3]);
  if (bare && bare[1].length > 3) {
    sheetName = m[3];
    start = { row: 0, col: 0 };
    end = start;
  }
  return {
    sheetName,
    row: start.row, col: start.col,
    bottomRow: end.row, rightCol: end.col,
  };
}

/** Parse a full '#…' anchor; returns the target or null. */
export function parseInternalRef(href) {
  if (typeof href !== 'string' || !href.startsWith('#')) return null;
  return parseInternalAnchor(href.slice(1));
}
