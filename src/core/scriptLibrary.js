/**
 * core/scriptLibrary.js
 *
 * Pure, immutable model for the collection of user scripts shown as tabs
 * in the script panel. No Vue, no DOM — every operation returns a NEW
 * library object `{ scripts: [{id, name, source, mode, trigger, enabled}],
 * activeId }`, which keeps state updates predictable and makes the module
 * trivially testable.
 *
 * Script MODES:
 *  - 'manual'   — run with the Run button / Ctrl+Enter only (default)
 *  - 'utility'  — never runs itself; its source is PREPENDED as a prelude
 *                  to every manual/trigger run (shared helpers)
 *  - 'onchange' — runs automatically when values change inside its
 *                  trigger { sheetName, range } (range null = whole sheet)
 *
 * A "library" is what gets persisted (see state/persistence.js).
 */

/** Starter source for the very first script (shown on first launch). */
export const STARTER_SOURCE = `// This script runs in a sandboxed worker with a COPY of your workbook.
// Press Run (or Ctrl+Enter) — changes are applied as ONE undoable step.
//
// sheet    = the ACTIVE sheet (writable)
// workbook = every sheet (read-only): names, activeName, getSheet(...)

console.log('Sheets in workbook:', workbook.names.join(', '));
console.log('Active sheet:', workbook.activeName);

const data = sheet.getData();      // 2D array of the used range
const header = data[0] ?? [];

// Example: double every numeric value below the header row.
for (let r = 1; r < data.length; r++) {
  for (let c = 0; c < header.length; c++) {
    const raw = data[r][c];
    const n = Number(raw);
    if (raw !== '' && !Number.isNaN(n)) {
      data[r][c] = String(n * 2);
    }
  }
}

sheet.setData(data);               // write the grid back
console.log('Rows processed:', data.length);

// Formatting is scriptable too — bold header row with a tinted fill.
// (capped at 26 columns so the example stays simple)
const lastCol = String.fromCharCode(65 + Math.max(Math.min(header.length, 26) - 1, 0));
sheet.getRange('A1:' + lastCol + '1').setStyle({ bold: true, bg: '#e0e7ff' });
sheet.getRange('A1:' + lastCol + '1').setFontColor('#1d4ed8');

return 'done';
`;

/** Shorter template used by the "+ Add script" button. */
export const NEW_SCRIPT_SOURCE = `// Runs with a COPY of your workbook; utilities (sum, average, …) are predefined.
// sheet: getRange("A1:B10") · getData()/setData(grid) — the ACTIVE sheet (writable)
// workbook: names · activeName · getSheet(nameOrIndex) — all sheets (read-only)
// Formatting: range.setStyle({ bold, bg, color, … }) · setBackgroundColor("#hex") · setFontColor("#hex")

return 'hello';
`;

let idCounter = 0;

/** Unique-enough id that works in browsers and Node without crypto. */
export function makeScriptId() {
  idCounter += 1;
  return `s${Date.now().toString(36)}_${idCounter}`;
}

/** "Script 1", "Script 2", … — first free number for the given names. */
export function nextScriptName(existingNames) {
  const used = new Set(existingNames);
  let n = 1;
  while (used.has(`Script ${n}`)) n += 1;
  return `Script ${n}`;
}

/** Create one script entry with defaults applied and the name trimmed. */
export function makeScript(name, source, id = makeScriptId(), mode = 'manual') {
  return {
    id,
    name: String(name ?? ''),
    source: String(source ?? ''),
    mode,
    trigger: mode === 'onchange' ? { sheetName: null, range: null } : null,
    enabled: true,
  };
}

/** A fresh library containing one default script. */
export function createDefaultLibrary() {
  const script = makeScript('Script 1', STARTER_SOURCE);
  return { scripts: [script], activeId: script.id };
}

function findIndex(library, id) {
  return library.scripts.findIndex((s) => s.id === id);
}

/** Utilities: prepended as a prelude to every run, never run themselves. */
export function utilityScripts(library) {
  return library.scripts.filter((s) => s.mode === 'utility' && s.enabled !== false);
}

/** Triggers (onchange scripts) that are currently enabled. */
export function triggerScripts(library) {
  return library.scripts.filter((s) => s.mode === 'onchange' && s.enabled !== false);
}

/** Append a new script (auto-named "Script N") and make it active. */
export function addScript(library) {
  const name = nextScriptName(library.scripts.map((s) => s.name));
  const script = makeScript(name, NEW_SCRIPT_SOURCE);
  return {
    scripts: [...library.scripts, script],
    activeId: script.id,
  };
}

/** Replace one script's source. Returns the same library when unchanged. */
export function updateSource(library, id, source) {
  const i = findIndex(library, id);
  if (i === -1) return library;
  const next = library.scripts[i].source;
  const text = String(source ?? '');
  if (next === text) return library;
  const scripts = [...library.scripts];
  scripts[i] = { ...scripts[i], source: text };
  return { ...library, scripts };
}

/** Rename a script; empty/whitespace names are rejected (kept as-is). */
export function renameScript(library, id, name) {
  const i = findIndex(library, id);
  const trimmed = String(name ?? '').trim();
  if (i === -1 || trimmed === '') return library;
  const scripts = [...library.scripts];
  scripts[i] = { ...scripts[i], name: trimmed };
  return { ...library, scripts };
}

/**
 * Delete a script and activate its neighbour (previous one at the end).
 * Deleting the LAST script resets that script to the starter template
 * instead of emptying the library, so the editor is never left unusable.
 */
export function removeScript(library, id) {
  const i = findIndex(library, id);
  if (i === -1) return library;
  if (library.scripts.length === 1) {
    const scripts = [{ ...library.scripts[0], source: STARTER_SOURCE }];
    return { scripts, activeId: scripts[0].id };
  }
  const scripts = library.scripts.filter((s) => s.id !== id);
  const activeId = scripts[Math.min(i, scripts.length - 1)].id;
  return { scripts, activeId };
}

/** Switch the active tab; unknown ids are ignored. */
export function setActive(library, id) {
  if (!library.scripts.some((s) => s.id === id) || library.activeId === id) {
    return library;
  }
  return { ...library, activeId: id };
}

/* ------------------------------------------------------------------ */
/* Modes / triggers / enabled                                          */
/* ------------------------------------------------------------------ */

/**
 * Change one script's mode. Switching TO 'onchange' seeds a default
 * trigger (whole active sheet); switching away clears the trigger.
 * Returns the same library when the mode is unknown or unchanged.
 */
export function setMode(library, id, mode, activeSheetName = null) {
  if (!['manual', 'utility', 'onchange'].includes(mode)) return library;
  const i = findIndex(library, id);
  if (i === -1) return library;
  const current = library.scripts[i];
  if (current.mode === mode) return library;
  const scripts = [...library.scripts];
  scripts[i] = {
    ...current,
    mode,
    trigger: mode === 'onchange'
      ? { sheetName: current.trigger?.sheetName ?? activeSheetName, range: null }
      : null,
  };
  return { ...library, scripts };
}

/**
 * Point one script's trigger at a sheet (by name) and/or A1 range.
 * `range: null` means "whole sheet". Unknown id or non-trigger mode:
 * no-op. Missing fields are left untouched.
 */
export function setTrigger(library, id, { sheetName, range } = {}) {
  const i = findIndex(library, id);
  if (i === -1 || library.scripts[i].mode !== 'onchange') return library;
  const current = library.scripts[i].trigger ?? { sheetName: null, range: null };
  const next = {
    sheetName: sheetName !== undefined ? sheetName : current.sheetName,
    range: range !== undefined ? range : current.range,
  };
  if (next.sheetName === current.sheetName && next.range === current.range) {
    return library;
  }
  const scripts = [...library.scripts];
  scripts[i] = { ...library.scripts[i], trigger: next };
  return { ...library, scripts };
}

/** Pause/resume a script without deleting it (used for triggers). */
export function setEnabled(library, id, enabled) {
  const i = findIndex(library, id);
  if (i === -1 || library.scripts[i].enabled === !!enabled) return library;
  const scripts = [...library.scripts];
  scripts[i] = { ...library.scripts[i], enabled: !!enabled };
  return { ...library, scripts };
}

/* ------------------------------------------------------------------ */
/* Validation / normalisation (used when loading from localStorage)    */
/* ------------------------------------------------------------------ */

function normalizeScript(raw, index) {
  if (typeof raw !== 'object' || raw === null) return null;
  const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : makeScriptId();
  const name = typeof raw.name === 'string' && raw.name.trim() !== ''
    ? raw.name.trim()
    : `Script ${index + 1}`;
  const source = typeof raw.source === 'string' ? raw.source : '';
  // Modes are additive: old libraries/files without `mode` migrate to
  // 'manual', which is exactly the old behaviour.
  const mode = ['manual', 'utility', 'onchange'].includes(raw.mode) ? raw.mode : 'manual';
  let trigger = null;
  if (mode === 'onchange') {
    const t = raw.trigger;
    trigger = {
      sheetName: typeof t?.sheetName === 'string' && t.sheetName !== '' ? t.sheetName : null,
      range: typeof t?.range === 'string' && t.range !== '' ? t.range : null,
    };
  }
  const enabled = raw.enabled !== false;
  return { id, name, source, mode, trigger, enabled };
}

/**
 * Validate an untrusted value as a library. Returns a cleaned library or
 * null when the shape is unusable (caller falls back to the default).
 * Duplicate ids are made unique so the tab list can never break.
 */
export function normalizeLibrary(raw) {
  if (typeof raw !== 'object' || raw === null || !Array.isArray(raw.scripts)) {
    return null;
  }
  const seen = new Set();
  const scripts = [];
  for (const s of raw.scripts) {
    const script = normalizeScript(s, scripts.length);
    if (!script) continue;
    while (seen.has(script.id)) {
      script.id = makeScriptId();
    }
    seen.add(script.id);
    scripts.push(script);
  }
  if (scripts.length === 0) return null;
  const activeId = scripts.some((s) => s.id === raw.activeId)
    ? raw.activeId
    : scripts[0].id;
  return { scripts, activeId };
}
