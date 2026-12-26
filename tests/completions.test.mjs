/**
 * tests/completions.test.mjs
 *
 * Tests for core/completions.js — the autocomplete vocabulary and
 * ranking for the script editor. Pure module, no browser needed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPLETIONS, tokenBefore, completionsFor, MAX_SUGGESTIONS,
} from '../src/core/completions.js';

/* --- tokenBefore --------------------------------------------------- */

test('tokenBefore returns the identifier token and caret span', () => {
  assert.deepEqual(tokenBefore('sheet.getValue(1)', 14), {
    start: 0, token: 'sheet.getValue', segment: 'getValue',
  });
});

test('tokenBefore stops at non-identifier characters', () => {
  // 'let x = sum(' — caret after '(' sees no token.
  assert.deepEqual(tokenBefore('let x = sum(', 12), {
    start: 12, token: '', segment: '',
  });
  // 'let x = su' — caret at end sees the partial token.
  assert.deepEqual(tokenBefore('let x = su', 10), {
    start: 8, token: 'su', segment: 'su',
  });
  // 'a = 5 ' — caret after the space sees nothing.
  assert.deepEqual(tokenBefore('a = 5 ', 6), {
    start: 6, token: '', segment: '',
  });
});

test('tokenBefore segment is the part after the last dot', () => {
  const { token, segment } = tokenBefore('range.setBold(', 13); // caret before '('
  assert.equal(token, 'range.setBold');
  assert.equal(segment, 'setBold');
});

/* --- completionsFor: basics ---------------------------------------- */

test('no popup below the trigger length unless forced', () => {
  assert.deepEqual(completionsFor('s', 1), []);
  assert.ok(completionsFor('s', 1, { force: true }).length > 0);
  assert.ok(completionsFor('sh', 2).length > 0);
});

test('prefix matches rank before substring matches', () => {
  const items = completionsFor('set', 3, { force: true });
  const labels = items.map((i) => i.label);
  assert.ok(labels.includes('sheet.setValue'));
  // Prefix matches come first.
  assert.ok(labels.indexOf('sheet.setValue') < labels.indexOf('console.log') ||
    !labels.includes('console.log'));
});

test('dot-aware: after "range." only matching receivers/segments show', () => {
  const items = completionsFor('range.get', 10);
  const labels = items.map((i) => i.label);
  assert.ok(labels.includes('range.getValues'), 'range.getValues should suggest');
  assert.ok(labels.includes('range.getStyle'));
});

test('receiver hint boosts same-receiver candidates', () => {
  const items = completionsFor('range.set', 9);
  const labels = items.map((i) => i.label);
  const first = labels[0];
  assert.ok(first.startsWith('range.'), `expected a range.* first, got ${first}`);
});

test('matching is case-insensitive', () => {
  const labels = completionsFor('SUM', 3).map((i) => i.label);
  assert.ok(labels.includes('sum'));
});

test('results are capped', () => {
  const items = completionsFor('', 0, { force: true });
  assert.ok(items.length <= MAX_SUGGESTIONS);
});

test('caret mid-token only sees the text before it', () => {
  // "setValue" typed but caret after "setV" -> still matches setValue.
  const items = completionsFor('sheet.setVal', 12);
  const labels = items.map((i) => i.label);
  assert.ok(labels.includes('sheet.setValue'));
  // Text AFTER the caret is ignored.
  const items2 = completionsFor('sheet.getValueZZZ', 12);
  assert.ok(!items2.some((i) => i.label === 'sheet.getValueZZZ'));
});

/* --- vocabulary shape ---------------------------------------------- */

test('every candidate has label/kind/insertText', () => {
  for (const item of COMPLETIONS) {
    assert.ok(typeof item.label === 'string' && item.label.length > 0);
    assert.ok(['api', 'range', 'util', 'global', 'keyword'].includes(item.kind),
      `bad kind on ${item.label}`);
    assert.ok(typeof item.insertText === 'string' && item.insertText.length > 0);
  }
});

test('key vocabulary is present', () => {
  const labels = COMPLETIONS.map((i) => i.label);
  for (const expected of [
    'sheet.getValue', 'sheet.setValue', 'sheet.getRange', 'sheet.getData',
    'sheet.setData', 'range.setStyle', 'range.setBackgroundColor',
    'range.setFontColor', 'range.getValues', 'range.setValues',
    'workbook.getSheet', 'sum', 'average', 'median', 'unique',
    'console.log', 'return', 'const',
  ]) {
    assert.ok(labels.includes(expected), `missing candidate: ${expected}`);
  }
});

test('function candidates insert with call parens', () => {
  const byLabel = Object.fromEntries(COMPLETIONS.map((i) => [i.label, i]));
  assert.equal(byLabel['sum'].insertText, 'sum()');
  assert.equal(byLabel['sheet.getRange'].insertText, 'sheet.getRange()');
  assert.equal(byLabel['console.log'].insertText, 'console.log()');
  assert.equal(byLabel['return'].insertText, 'return');
});
