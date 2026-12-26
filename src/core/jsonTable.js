/**
 * core/jsonTable.js
 *
 * Turns a JSON array into a flat string grid suitable for the sheet:
 *  - every element of the top-level array becomes one row;
 *  - plain objects are flattened to dotted paths (nested objects use dots,
 *    e.g. "address.city"), arrays flatten with numeric indices ("tags.0");
 *  - the header row is the union of all paths, in first-seen order;
 *  - missing fields become empty cells.
 *
 * Not a perfect fit for every document (deeply jagged JSON gets wide), but
 * a quick way to look at API responses. Pure: no Vue, no DOM.
 */

/** True for plain objects (not null, not arrays). */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Leaf value -> cell string. null/undefined never reach here. */
function formatValue(value) {
  return typeof value === 'string' ? value : String(value);
}

/**
 * Recursively collect `path -> string` entries from one JSON value.
 * null/undefined contribute nothing; empty containers contribute nothing.
 */
function flatten(value, prefix, out) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      flatten(item, prefix === null ? String(i) : `${prefix}.${i}`, out);
    });
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      flatten(item, prefix === null ? key : `${prefix}.${key}`, out);
    }
  } else if (value !== null && value !== undefined) {
    out[prefix] = formatValue(value);
  }
}

/**
 * Parse JSON text and convert it to a grid of strings.
 * Returns [] when the array is empty or carries no usable fields.
 * Throws a human-readable Error on invalid JSON or a non-array root.
 */
export function jsonToGrid(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid JSON: ${err.message}`);
  }
  if (!Array.isArray(data)) {
    throw new Error('Expected a JSON array of objects, got ' +
      (data === null ? 'null' : typeof data) + '.');
  }

  const rows = data.map((item) => {
    const row = {};
    if (isPlainObject(item)) {
      flatten(item, null, row);
    } else if (Array.isArray(item)) {
      // A row that is itself an array: index-keyed columns ("0", "1", ...).
      flatten(item, null, row);
    } else if (item !== null && item !== undefined) {
      // A lone primitive row lands in the unnamed column.
      row[''] = formatValue(item);
    }
    return row;
  });

  // Union of all paths, first-seen order.
  const columns = [];
  const seen = new Set();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) { seen.add(key); columns.push(key); }
    }
  }
  if (columns.length === 0) return [];

  const grid = [columns];
  for (const row of rows) {
    grid.push(columns.map((key) => row[key] ?? ''));
  }
  return grid;
}
