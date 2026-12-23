/**
 * composables/useCsvFile.js
 *
 * Browser-side file access for CSV import/export: the native file picker and
 * the download helper. Kept out of core/csv.js (pure parsing) and out of the
 * store actions (pure data flow) so each layer stays testable.
 */

/**
 * Open the native "Open" dialog filtered to CSV files.
 * Resolves with { name, text } or null when the user cancels.
 */
export function pickCsvFile() {
  return new Promise((resolve) => {
    // A fresh input per call: a shared element would keep the closure (and
    // its resolve) of a previous, cancelled dialog alive.
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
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

/** Trigger a browser download of the given CSV text. */
export function downloadCsv(name, text) {
  // BOM prefix so Excel detects UTF-8 correctly.
  const blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
