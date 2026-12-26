/**
 * core/zipFile.js
 *
 * Thin, defensive wrapper around fflate for the .vwb workbook container.
 * Pure (no DOM, no Vue) so it can be unit-tested with node --test.
 *
 * A "zip file" here is just a set of named entries whose contents are
 * text or bytes. The wrapper adds the limits a browser app should impose
 * when unzipping untrusted input (an attacker-crafted archive must not be
 * able to exhaust memory): bounded entry count and bounded total size.
 */
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

/** Hard limits applied when READING an archive (zip-bomb defence). */
export const MAX_ENTRIES = 1000;
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024; // 64 MB of uncompressed data

function toBytes(data) {
  return typeof data === 'string' ? strToU8(data) : data;
}

/**
 * Create a zip archive (an archive with no entries could never be
 * decoded, so an empty file list is refused).
 * @param {Array<{name: string, data: string|Uint8Array}>} files
 * @returns {Uint8Array} the archive bytes
 */
export function encodeZip(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('Cannot create a zip archive with no files.');
  }
  const dict = {};
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || file.name.length === 0) {
      throw new Error('Invalid zip entry: missing name');
    }
    if (dict[file.name]) throw new Error(`Duplicate zip entry: ${file.name}`);
    dict[file.name] = toBytes(file.data);
  }
  return zipSync(dict);
}

/**
 * Read a zip archive into memory.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {Map<string, Uint8Array>} entry name -> raw bytes
 * @throws {Error} with a clear message when the data is not a valid zip or
 *   exceeds the safety limits above.
 */
export function decodeZip(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? 0);
  if (view.length === 0) throw new Error('File is empty.');

  let entries;
  try {
    entries = unzipSync(view);
  } catch {
    throw new Error('Not a valid .vwb file (corrupt or not a zip archive).');
  }

  const names = Object.keys(entries);
  if (names.length === 0) throw new Error('The .vwb archive contains no files.');
  if (names.length > MAX_ENTRIES) {
    throw new Error(`Too many entries in archive (limit ${MAX_ENTRIES}).`);
  }
  let total = 0;
  for (const name of names) {
    total += entries[name].length;
    if (total > MAX_TOTAL_BYTES) {
      throw new Error('Archive is too large (uncompressed size limit exceeded).');
    }
  }

  const out = new Map();
  for (const name of names) out.set(name, entries[name]);
  return out;
}

/** Decode one entry as UTF-8 text (throws when the entry is missing). */
export function decodeText(entries, name) {
  const data = entries.get(name);
  if (!data) throw new Error(`Missing "${name}" in .vwb archive.`);
  return strFromU8(data);
}

/** Parse an entry as JSON with a context-aware error message. */
export function decodeJson(entries, name) {
  const text = decodeText(entries, name);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`"${name}" in the .vwb archive is not valid JSON.`);
  }
}
