/**
 * tests/scriptLibrary.test.mjs
 *
 * Node-based tests for the pure script-library model (no browser needed).
 * Run:  node tests/scriptLibrary.test.mjs
 */
import {
  createDefaultLibrary, addScript, removeScript, renameScript,
  setActive, updateSource, normalizeLibrary, nextScriptName,
  setMode, setTrigger, setEnabled, utilityScripts, triggerScripts,
  STARTER_SOURCE, makeScript,
} from '../src/core/scriptLibrary.js';

let passed = 0;
let failed = 0;

function check(label, cond) {
  if (cond) { passed += 1; }
  else { failed += 1; console.error('FAIL:', label); }
}

function eq(label, a, b) {
  check(label, JSON.stringify(a) === JSON.stringify(b));
}

/* --- defaults ------------------------------------------------------ */
{
  const lib = createDefaultLibrary();
  check('default has one script', lib.scripts.length === 1);
  check('default activeId points at it', lib.scripts[0].id === lib.activeId);
  check('default source is the starter', lib.scripts[0].source === STARTER_SOURCE);
  check('default name is "Script 1"', lib.scripts[0].name === 'Script 1');
}

/* --- add ----------------------------------------------------------- */
{
  let lib = createDefaultLibrary();
  lib = addScript(lib);
  check('add grows to two', lib.scripts.length === 2);
  check('add activates the new tab', lib.activeId === lib.scripts[1].id);
  check('second script auto-named', lib.scripts[1].name === 'Script 2');
  lib = addScript(lib);
  check('third script auto-named', lib.scripts[2].name === 'Script 3');
  check('ids are unique', new Set(lib.scripts.map((s) => s.id)).size === 3);
}

/* --- nextScriptName ------------------------------------------------ */
{
  eq('next free name skips used', nextScriptName(['Script 1', 'Script 3']), 'Script 2');
  eq('next from empty', nextScriptName([]), 'Script 1');
  eq('odd names ignored', nextScriptName(['Daily report']), 'Script 1');
}

/* --- updateSource -------------------------------------------------- */
{
  let lib = createDefaultLibrary();
  const id = lib.scripts[0].id;
  const updated = updateSource(lib, id, 'console.log(1);');
  check('updateSource returns new object', updated !== lib);
  check('source updated', updated.scripts[0].source === 'console.log(1);');
  const same = updateSource(updated, id, 'console.log(1);');
  check('no-op update returns same library', same === updated);
  check('unknown id is a no-op', updateSource(lib, 'nope', 'x') === lib);
}

/* --- rename -------------------------------------------------------- */
{
  let lib = createDefaultLibrary();
  const id = lib.scripts[0].id;
  lib = renameScript(lib, id, '  Monthly   ');
  check('rename trims', lib.scripts[0].name === 'Monthly');
  lib = renameScript(lib, id, '   ');
  check('whitespace name rejected', lib.scripts[0].name === 'Monthly');
  lib = renameScript(lib, id, '');
  check('empty name rejected', lib.scripts[0].name === 'Monthly');
  check('unknown id is a no-op', renameScript(lib, 'nope', 'x') === lib);
}

/* --- setActive ----------------------------------------------------- */
{
  let lib = createDefaultLibrary();
  lib = addScript(lib);
  const first = lib.scripts[0].id;
  const switched = setActive(lib, first);
  check('switch activates target', switched.activeId === first);
  check('unknown id keeps active', setActive(switched, 'nope') === switched);
  check('re-setting active is a no-op', setActive(switched, first) === switched);
}

/* --- remove -------------------------------------------------------- */
{
  let lib = createDefaultLibrary();
  lib = addScript(lib);
  lib = addScript(lib);
  const [a, b, c] = lib.scripts.map((s) => s.id);
  lib = removeScript(lib, b);
  check('remove shrinks', lib.scripts.length === 2);
  check('removed tab is gone', lib.scripts.every((s) => s.id !== b));
  check('neighbour activated', lib.activeId === c);

  // Removing the last tab resets it instead of emptying the library.
  let one = createDefaultLibrary();
  one = updateSource(one, one.scripts[0].id, 'my own code');
  const kept = removeScript(one, one.scripts[0].id);
  check('last tab never removed', kept.scripts.length === 1);
  check('last tab reset to starter', kept.scripts[0].source === STARTER_SOURCE);
  check('unknown remove is a no-op', removeScript(kept, 'nope') === kept);
}

/* --- normalizeLibrary ---------------------------------------------- */
{
  check('null rejected', normalizeLibrary(null) === null);
  check('non-object rejected', normalizeLibrary(42) === null);
  check('empty scripts rejected', normalizeLibrary({ scripts: [] }) === null);
  check('scripts not array rejected', normalizeLibrary({ scripts: 'x' }) === null);

  const good = normalizeLibrary({
    scripts: [
      { id: 'a', name: 'One', source: 'x' },
      { id: 'a', name: '', source: 7 },            // dup id + bad name/source
      { id: 'b' },                                  // missing source
    ],
    activeId: 'zz',                                 // unknown active
  });
  check('valid library loads', good !== null);
  check('all entries kept', good.scripts.length === 3);
  check('duplicate id replaced', new Set(good.scripts.map((s) => s.id)).size === 3);
  check('bad name gets fallback', good.scripts[1].name === 'Script 2');
  check('non-string source becomes ""', good.scripts[1].source === '');
  check('missing source becomes ""', good.scripts[2].source === '');
  check('unknown activeId falls back to first', good.activeId === good.scripts[0].id);

  const keep = normalizeLibrary({
    scripts: [{ id: 'a', name: 'A', source: '' }],
    activeId: 'a',
  });
  check('known activeId preserved', keep.activeId === 'a');
}

/* --- makeScript defaults ------------------------------------------- */
{
  const s = makeScript(null, undefined, 'fixed-id');
  eq('makeScript coerces name/source', [s.id, s.name, s.source], ['fixed-id', '', '']);
  check('default mode is manual', s.mode === 'manual');
  check('manual has no trigger', s.trigger === null);
  check('enabled by default', s.enabled === true);
}

/* --- setMode / setTrigger / setEnabled ------------------------------ */
{
  let lib = createDefaultLibrary();
  const id = lib.scripts[0].id;

  lib = setMode(lib, id, 'utility');
  check('setMode utility', lib.scripts[0].mode === 'utility');
  check('utility clears trigger', lib.scripts[0].trigger === null);

  lib = setMode(lib, id, 'onchange', 'Sheet2');
  check('setMode onchange', lib.scripts[0].mode === 'onchange');
  eq('onchange seeds trigger', lib.scripts[0].trigger, { sheetName: 'Sheet2', range: null });

  lib = setTrigger(lib, id, { range: 'B2:D9' });
  eq('setTrigger updates range only', lib.scripts[0].trigger,
    { sheetName: 'Sheet2', range: 'B2:D9' });
  check('setTrigger no-op returns same lib',
    setTrigger(lib, id, { range: 'B2:D9' }) === lib);
  check('setTrigger on manual script is no-op',
    setTrigger(lib, 'nope', { range: 'A1' }) === lib);

  lib = setMode(lib, id, 'manual');
  check('switching away clears trigger', lib.scripts[0].trigger === null);
  check('unknown mode is no-op', setMode(lib, id, 'bogus') === lib);

  lib = setMode(lib, id, 'onchange', 'Sheet1');
  lib = setEnabled(lib, id, false);
  check('disabled script', lib.scripts[0].enabled === false);
  check('same value is no-op', setEnabled(lib, id, false) === lib);
  lib = setEnabled(lib, id, true);
  check('re-enabled', lib.scripts[0].enabled === true);
}

/* --- utilityScripts / triggerScripts / normalize migration --------- */
{
  let lib = createDefaultLibrary();
  const id = lib.scripts[0].id;
  lib = addScript(lib);
  lib = addScript(lib);
  const [a, b, c] = lib.scripts.map((s) => s.id);
  lib = setMode(lib, a, 'utility');
  lib = setMode(lib, b, 'onchange', 'Sheet1');
  lib = setEnabled(lib, b, false);

  eq('utilityScripts picks utilities only', utilityScripts(lib).map((s) => s.id), [a]);
  eq('triggerScripts picks enabled triggers only', triggerScripts(lib).map((s) => s.id), []);
  lib = setEnabled(lib, b, true);
  eq('enabled trigger shows up', triggerScripts(lib).map((s) => s.id), [b]);

  // Old-format library (no mode fields) migrates to manual.
  const old = normalizeLibrary({
    scripts: [{ id: 'x', name: 'Old', source: 'return 1;' }],
    activeId: 'x',
  });
  check('old script migrates to manual', old.scripts[0].mode === 'manual');
  check('migrated script enabled', old.scripts[0].enabled === true);

  // onchange with junk trigger normalises safely.
  const t = normalizeLibrary({
    scripts: [{ id: 'y', name: 'T', source: '', mode: 'onchange', trigger: { sheetName: 5, range: '##' }, enabled: 'yes' }],
    activeId: 'y',
  });
  check('junk sheetName becomes null', t.scripts[0].trigger.sheetName === null);
  check('range kept as string', t.scripts[0].trigger.range === '##');
  check('non-boolean enabled coerced truthy→true', t.scripts[0].enabled === true);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
