/**
 * composables/useCsvFile.js
 *
 * Browser-side file access for CSV/JSON import and CSV export: the native
 * file picker and the download helper. Kept out of core/ (pure parsing) and
 * out of the store actions (pure data flow) so each layer stays testable.
 */

/**
 * Open the native "Open" dialog filtered by `accept`.
 * Resolves with { name, text } or null when the user cancels.
 */
function pickFile(accept) {
  return new Promise((resolve) => {
    // A fresh input per call: a shared element would keep the closure (and
    // its resolve) of a previous, cancelled dialog alive.
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) { resolve(null); return; }
      try {
        const text = await file.text();
        resolve({ name: file.name, text });
      } catch {
        resolve(null);
      }
    });
    input.click();
  });
}

/** Open the native "Open" dialog filtered to CSV files. */
export function pickCsvFile() {
  return pickFile('.csv,text/csv');
}

/** Open the native "Open" dialog filtered to JSON files. */
export function pickJsonFile() {
  return pickFile('.json,application/json');
}

/** Trigger a browser download of raw bytes under the given name. */
export function downloadBlob(name, bytes, mime = 'application/octet-stream') {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Trigger a browser download of the given CSV text. */
export function downloadCsv(name, text) {
  // BOM prefix so Excel detects UTF-8 correctly.
  downloadBlob(name, `\uFEFF${text}`, 'text/csv;charset=utf-8;');
}

/** Open the native "Open" dialog filtered to .vwb workbook files. */
export function pickWorkbookFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.vwb,application/zip';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) { resolve(null); return; }
      try {
        resolve({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
      } catch {
        resolve(null);
      }
    });
    input.click();
  });
}
