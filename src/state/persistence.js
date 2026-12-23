/**
 * state/persistence.js
 *
 * localStorage-backed save/load with validation.
 * Kept isolated from the store so the storage backend could later be
 * swapped (IndexedDB, server sync, ...) without touching app logic.
 */
import { normalizeLibrary, makeScript } from '../core/scriptLibrary.js';

const STORAGE_KEY = 'vue-spreadsheet:workbook:v1';

export function saveWorkbook(sheet) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      cells: sheet.cells,
    }));
    return true;
  } catch {
    return false;
  }
}

export function loadWorkbook() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (
      typeof data !== 'object' || data === null ||
      !Number.isInteger(data.rowCount) || !Number.isInteger(data.colCount) ||
      data.rowCount < 1 || data.colCount < 1 ||
      typeof data.cells !== 'object' || data.cells === null
    ) {
      return null;
    }
    // Defensive: keep only well-formed cells that are inside the bounds.
    const cells = {};
    for (const [key, cell] of Object.entries(data.cells)) {
      const [r, c] = key.split(':').map(Number);
      if (
        Number.isInteger(r) && Number.isInteger(c) &&
        r >= 0 && r < data.rowCount && c >= 0 && c < data.colCount &&
        cell && typeof cell.value === 'string'
      ) {
        cells[key] = { value: cell.value, style: { ...(cell.style ?? {}) } };
      }
    }
    return { rowCount: data.rowCount, colCount: data.colCount, cells };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Script library (persisted separately from the workbook)              */
/* ------------------------------------------------------------------ */

const SCRIPT_KEY = 'vue-spreadsheet:scripts:v2';
const LEGACY_SCRIPT_KEY = 'vue-spreadsheet:script:v1'; // single-source format

/** Remember the whole script library (tabs + sources + active tab). */
export function saveScripts(library) {
  try {
    localStorage.setItem(SCRIPT_KEY, JSON.stringify(library));
    // The legacy single-script key is superseded — drop it once migrated.
    localStorage.removeItem(LEGACY_SCRIPT_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Load the script library, or null when nothing valid was saved.
 * Transparently migrates the legacy single-script key ('…:script:v1',
 * a bare source string) into a one-tab library.
 */
export function loadScripts() {
  try {
    const raw = localStorage.getItem(SCRIPT_KEY);
    if (typeof raw === 'string' && raw !== '') {
      const library = normalizeLibrary(JSON.parse(raw));
      if (library) return library;
    }
    const legacy = localStorage.getItem(LEGACY_SCRIPT_KEY);
    if (typeof legacy === 'string' && legacy !== '') {
      // Legacy format: the value is a RAW source string (the old
      // saveScriptSource stored String(source), not JSON).
      const script = makeScript('Script 1', legacy);
      localStorage.removeItem(LEGACY_SCRIPT_KEY); // superseded — drop it
      return { scripts: [script], activeId: script.id };
    }
    return null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* UI layout preferences (panel widths, …)                              */
/* ------------------------------------------------------------------ */

const UI_KEY = 'vue-spreadsheet:ui:v1';

/** Read the UI preferences object (always returns a plain object). */
function loadUiPrefs() {
  try {
    const data = JSON.parse(localStorage.getItem(UI_KEY));
    return typeof data === 'object' && data !== null ? data : {};
  } catch {
    return {};
  }
}

function saveUiPrefs(prefs) {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

/** Remember the script panel width (px). Only sane integers are stored. */
export function saveScriptPanelWidth(px) {
  if (!Number.isFinite(px)) return false;
  return saveUiPrefs({ ...loadUiPrefs(), scriptPanelWidth: Math.round(px) });
}

/** Saved script panel width in px, or null when nothing valid was saved. */
export function loadScriptPanelWidth() {
  const px = loadUiPrefs().scriptPanelWidth;
  if (!Number.isFinite(px) || px < 260 || px > 1600) return null;
  return Math.round(px);
}

export function clearWorkbook() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
