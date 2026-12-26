/**
 * tests/triggerEngine.test.mjs
 *
 * Node-based tests for the pure trigger-decision logic.
 * Run:  node tests/triggerEngine.test.mjs
 */
import {
  diffGrids, rectsOverlap, resolveTrigger, triggersHit, createRunawayGuard,
} from '../src/core/triggerEngine.js';

let passed = 0;
let failed = 0;

function check(label, cond) {
  if (cond) { passed += 1; }
  else { failed += 1; console.error('FAIL:', label); }
}

function eq(label, a, b) {
  check(label, JSON.stringify(a) === JSON.stringify(b));
}

/* --- diffGrids ------------------------------------------------------ */
{
  eq('identical grids → null', diffGrids([['a', 'b']], [['a', 'b']]), null);
  eq('single cell change', diffGrids([['1', '2']], [['1', '9']]),
    { top: 0, left: 1, bottom: 0, right: 1 });
  eq('bounding rect of scattered edits',
    diffGrids([['1', '2'], ['3', '4']], [['1', '9'], ['8', '4']]),
    { top: 0, left: 0, bottom: 1, right: 1 });
  eq('added row counts as change',
    diffGrids([['a']], [['a'], ['b']]),
    { top: 1, left: 0, bottom: 1, right: 0 });
  eq('ragged rows compare over union extent',
    diffGrids([['a', 'b']], [['a', 'b', 'c']]),
    { top: 0, left: 2, bottom: 0, right: 2 });
  eq('empty vs empty → null', diffGrids([], []), null);
}

/* --- rectsOverlap ---------------------------------------------------- */
{
  const r = { top: 1, left: 1, bottom: 3, right: 3 };
  check('overlap', rectsOverlap(r, { top: 2, left: 2, bottom: 5, right: 5 }));
  check('touching edge overlaps', rectsOverlap(r, { top: 0, left: 1, bottom: 1, right: 5 }));
  check('diagonal corner does not overlap', rectsOverlap(r, { top: 4, left: 4, bottom: 4, right: 4 }) === false);
  check('disjoint above', !rectsOverlap(r, { top: 0, left: 1, bottom: 0, right: 1 }));
  check('disjoint right', !rectsOverlap(r, { top: 1, left: 4, bottom: 2, right: 5 }));
}

/* --- resolveTrigger --------------------------------------------------- */
const NAMES = ['Sheet1', 'Data'];
{
  eq('non-trigger mode → null',
    resolveTrigger({ mode: 'manual', enabled: true }, NAMES), null);
  eq('disabled trigger → null',
    resolveTrigger({ mode: 'onchange', enabled: false, trigger: { sheetName: 'Sheet1', range: null } }, NAMES), null);
  eq('missing sheet → null',
    resolveTrigger({ mode: 'onchange', enabled: true, trigger: { sheetName: 'Ghost', range: null } }, NAMES), null);
  eq('no sheet configured → null',
    resolveTrigger({ mode: 'onchange', enabled: true, trigger: { sheetName: null, range: null } }, NAMES), null);
  eq('whole-sheet trigger',
    resolveTrigger({ mode: 'onchange', enabled: true, trigger: { sheetName: 'Data', range: null } }, NAMES),
    { sheetName: 'Data', range: null });
  eq('range trigger parsed',
    resolveTrigger({ mode: 'onchange', enabled: true, trigger: { sheetName: 'Data', range: 'B2:C4' } }, NAMES),
    { sheetName: 'Data', range: { top: 1, left: 1, bottom: 3, right: 2 } });
  eq('unparseable range degrades to whole sheet',
    resolveTrigger({ mode: 'onchange', enabled: true, trigger: { sheetName: 'Data', range: 'zz!' } }, NAMES),
    { sheetName: 'Data', range: null });
}

/* --- triggersHit ------------------------------------------------------- */
{
  const t1 = { mode: 'onchange', enabled: true, trigger: { sheetName: 'Sheet1', range: 'A1:B2' } };
  const t2 = { mode: 'onchange', enabled: true, trigger: { sheetName: 'Sheet1', range: null } };
  const t3 = { mode: 'onchange', enabled: true, trigger: { sheetName: 'Data', range: null } };
  const all = [t1, t2, t3];
  const inside = { sheetName: 'Sheet1', sheetNames: NAMES, changedRect: { top: 0, left: 0, bottom: 1, right: 1 } };
  eq('edit inside range hits both Sheet1 triggers',
    triggersHit(all, inside), [t1, t2]);
  const outside = { sheetName: 'Sheet1', sheetNames: NAMES, changedRect: { top: 9, left: 9, bottom: 9, right: 9 } };
  eq('edit outside range hits only whole-sheet trigger',
    triggersHit(all, outside), [t2]);
  const other = { sheetName: 'Data', sheetNames: NAMES, changedRect: { top: 0, left: 0, bottom: 0, right: 0 } };
  eq('edit on other sheet hits only its triggers',
    triggersHit(all, other), [t3]);
  eq('no changes hits nothing',
    triggersHit(all, { sheetName: 'Sheet1', sheetNames: NAMES, changedRect: null }), []);
}

/* --- createRunawayGuard ------------------------------------------------ */
{
  const guard = createRunawayGuard({ maxRuns: 3, windowMs: 100 });
  check('first runs under limit', !guard.note(0) && !guard.note(10) && !guard.note(20));
  check('4th run in window exceeds', guard.note(30));
  check('still exceeds while inside window', guard.note(40));
  check('old timestamps drain outside window', !guard.note(200));
  check('window rebuilds count then exceeds',
    !guard.note(210) && !guard.note(220) && guard.note(230));
  guard.reset();
  check('reset forgets history', !guard.note(500));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
