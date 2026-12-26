// Link every cell in Enrollment__c!Application__c to the matching Id
// row on the Application__c sheet. Run with Enrollment__c ACTIVE.
const enroll = sheet;                          // writable: active sheet
const apps   = workbook.getSheet('Application__c'); // readable

function headerCol(grid, name) {
  const i = grid[0].findIndex(h => String(h).trim().toLowerCase() === name.toLowerCase());
  if (i === -1) throw new Error('Header "' + name + '" not found in row 1');
  return i;
}
function colLabel(i) { // 0-based column index -> "A", "B", ... "AA"
  let s = '';
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s;
  return s;
}

const enrollGrid = enroll.getData();
const appsGrid   = apps.getData();

const linkCol = headerCol(enrollGrid, 'Application__c');
const idCol   = headerCol(appsGrid, 'Id');
const idLabel = colLabel(idCol);

// Id -> row index (0-based) on Application__c
const idToRow = new Map();
for (let i = 1; i < appsGrid.length; i++) {
  const id = String(appsGrid[i][idCol] ?? '').trim();
  if (id) idToRow.set(id.toLowerCase(), i);
}

let linked = 0, missing = 0;
for (let r = 1; r < enrollGrid.length; r++) {
  const v = String(enrollGrid[r][linkCol] ?? '').trim();
  if (!v) continue;
  const targetRow = idToRow.get(v.toLowerCase());
  if (targetRow == null) {
    missing++;
    console.log('Row ' + (r + 1) + ': "' + v + '" not found in Application__c!Id');
    continue;
  }
  const cellRef = colLabel(linkCol) + (r + 1);
  enroll.getRange(cellRef).setHyperlink('#Application__c!' + idLabel + (targetRow + 1));
  linked++;
}
console.log('Done: ' + linked + ' linked, ' + missing + ' not matched.');
return linked;
