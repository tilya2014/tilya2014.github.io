
// Test harness for core/scriptUtils.js — runs the REAL modules.
import * as U from '../src/core/scriptUtils.js';
import { runScriptSource } from '../src/core/scriptApi.js';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; } else { fail++; console.log(`FAIL ${name}: got ${g}, want ${w}`); }
};

// --- pure utils ---
eq('sum flat', U.sum(1, 2, 3), 6);
eq('sum array', U.sum([1, 2, 3, 4]), 10);
eq('sum 2D grid', U.sum([[1, 2], [3, 4]]), 10);
eq('sum mixed', U.sum([1, [2, ['3', 'x', '']], 4]), 10);
eq('sum empty', U.sum([]), 0);
eq('sum skips junk', U.sum(['', ' ', 'abc', true, null, undefined, '5']), 5);
eq('average', U.average([1, 2, 3, 4]), 2.5);
eq('avg alias', U.avg([1, 2, 3]), 2);
eq('average empty -> null', U.average([]), null);
eq('min', U.min([5, 2, 9]), 2);
eq('max', U.max([5, 2, 9]), 9);
eq('min empty -> null', U.min([]), null);
eq('max across args', U.max(1, [10], [[20]]), 20);
eq('count', U.count(['a', 1, '', '3', null]), 2);
eq('median odd', U.median([3, 1, 2]), 2);
eq('median even', U.median([1, 2, 3, 4]), 2.5);
eq('median empty -> null', U.median([]), null);
// --- find ---
// Range-like object with absolute position (same shape the script API hands out).
const mkRange = (startRow, startCol, grid) => ({
  values: grid, startRow, startCol,
  get numRows() { return grid.length; },
  get numCols() { return grid[0].length; },
});
eq('find range -> absolute id', U.find(mkRange(1, 1, [['a', 'b'], ['c', 'Ana']]), 'Ana'), 'C3');
eq('find range first match wins', U.find(mkRange(0, 0, [['x', 5], [5, 'x']]), 5), 'B1');
eq('find range not found -> null', U.find(mkRange(0, 0, [['a']]), 'z'), null);
eq('find range number vs string cell', U.find(mkRange(0, 0, [['1', '2'], ['3', '4']]), 3), 'A2');
eq('find range null -> first empty id', U.find(mkRange(2, 0, [['', 'a'], ['b', '']])), 'A3');
// 2D grid without position: assumed to start at A1.
eq('find grid -> id from A1', U.find([['a', 'b'], ['c', 'd']], 'd'), 'B2');
// 1D array -> index.
eq('find 1D -> index', U.find(['a', 'b', 'c'], 'b'), 1);
eq('find 1D loose number', U.find(['a', 2, 3], '3'), 2);
eq('find 1D missing -> null', U.find(['a'], 'z'), null);
// String -> character index.
eq('find string', U.find('hello world', 'world'), 6);
eq('find string missing -> null', U.find('hello', 'z'), null);
// Non-containers never blow up.
eq('find null container -> null', U.find(null, 'a'), null);
eq('find number container -> null', U.find(5, 'a'), null);
// Empty range grid stays empty.
eq('find empty grid -> null', U.find(mkRange(0, 0, []), 'a'), null);

eq('indexOf array', U.indexOf(['a', 'b', 'c'], 'b'), 1);
eq('indexOf missing', U.indexOf(['a'], 'z'), -1);
eq('indexOf string', U.indexOf('hello world', 'world'), 6);
eq('includes', U.includes([1, 2], 2), true);
eq('includes false', U.includes([1, 2], 3), false);
eq('unique', U.unique([1, 1, 2, '1', 2]), [1, 2, '1']);
eq('flatten', U.flatten([1, [2, [3, ['4']]], 5]), [1, 2, 3, '4', 5]); // strings kept as-is

// --- injection through runScriptSource (same path the worker uses) ---
const snap = { values: [['1', '2', '3'], ['4', '5', '6']], numCols: 3, selection: null };
const r1 = runScriptSource('return sum(sheet.getDataRange());', snap);
eq('script sum of grid', r1.result, '21'); // 1+2+3+4+5+6
const r2 = runScriptSource('return average(sheet.getRange("A1:B2"));', snap);
eq('script average of range', r2.result, '3');
const r3 = runScriptSource('return [min(sheet.getData()), max(sheet.getData()), median(sheet.getData())];', snap);
eq('script min/max/median', r3.result, '[1,6,3.5]');
const r4 = runScriptSource('return indexOf(sheet.getData()[1], "5");', snap);
eq('script indexOf row', r4.result, '1');
// find() through the real executor: absolute ids, offset ranges, null compare.
const f1 = runScriptSource('return find(sheet.getRange("B2:C2"), "6");', snap);
eq('script find range -> id', f1.result, 'C2');
const f2 = runScriptSource('return find(sheet.getDataRange(), 4);', snap);
eq('script find number matches "4"', f2.result, 'A2');
const f3 = runScriptSource('return find(sheet.getDataRange(), null);', snap);
eq('script find empty cell -> null', f3.result, 'null');
const f4 = runScriptSource('return find(sheet.getData(), "missing");', snap);
eq('script find absent -> null', f4.result, 'null');
const f5 = runScriptSource('const names = null; return find(names, "Ana");', snap);
eq('script find null container -> null', f5.result, 'null'); // no crash, clean null
// find() + setValue combo: locate a cell, then write to it in the same run.
const f6 = runScriptSource('const id = find(sheet.getData(), "5"); sheet.setValue(id, "five"); return id;', snap);
eq('script find then setValue', [f6.result, f6.values[1][1]], ['B2', 'five']);
// undeclared variable -> caught ReferenceError, values left untouched
const f7 = runScriptSource('return find(nope, 1);', snap);
eq('script find undeclared -> error', [f7.error ? f7.error.name : null, f7.values[0][0]], ['ReferenceError', '1']);
// script shadowing a utility must still work (no redeclaration crash)
const r5 = runScriptSource('const sum = 42; return sum;', snap);
eq('shadow utility', r5.result, '42');
// errors still propagate
const r6 = runScriptSource('return sheet.nope.explode();', snap);
eq('error propagated', r6.error ? r6.error.name : null, 'TypeError');

console.log(`RESULT pass=${pass} fail=${fail}`);
process.exitCode = fail ? 1 : 0;
