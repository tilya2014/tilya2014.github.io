import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScriptEnv, runScriptSource } from '../src/core/scriptApi.js';

function snapshot() {
  return {
    sheets: [{ name: 'Sheet1', values: [['a', 'b'], ['c', 'd']] }],
    activeIndex: 0,
    selection: { top: 0, left: 0, bottom: 0, right: 0 },
  };
}

test('createScriptEnv exposes the captured logs array', () => {
  const env = createScriptEnv(snapshot());
  env.console.log('via env');
  assert.deepEqual(env.logs, ['via env']);
});

test('runScriptSource returns console output in logs', () => {
  const out = runScriptSource(
    'console.log("hello", 42); console.warn("careful");',
    snapshot(),
  );
  assert.equal(out.error, null);
  assert.deepEqual(out.logs, ['hello 42', 'careful']);
});

test('runScriptSource returns touched styles without throwing (regression: styles ref)', () => {
  const out = runScriptSource(
    'sheet.getRange("B1:B2").setBackgroundColor("#500"); sheet.getRange("A1").setBold();',
    snapshot(),
  );
  assert.equal(out.error, null);
  assert.deepEqual(out.styles, {
    '0:1': { bg: '#500' },
    '1:1': { bg: '#500' },
    '0:0': { bold: true },
  });
  // The store reads out.formatTouched to know which cells to restyle —
  // it must be present and serializable (worker round-trip).
  assert.deepEqual(out.formatTouched.sort(), ['0:0', '0:1', '1:1']);
});

test('runScriptSource truncates runaway logs but never drops the array', () => {
  const out = runScriptSource('for (let i = 0; i < 100000; i++) console.log(i);', snapshot());
  assert.ok(Array.isArray(out.logs));
  assert.ok(out.logs.length < 100000);
  assert.ok(out.logs.some((l) => l.includes('truncated')));
});

test('scripts can set and clear hyperlinks via setStyle / setHyperlink', () => {
  const out = runScriptSource(
    'sheet.getRange("A1").setStyle({ link: "https://example.com" });' +
    'sheet.getRange("B1:B2").setHyperlink("#Sheet1!C7");' +
    'sheet.getRange("A2").setStyle({ link: null });',
    snapshot(),
  );
  assert.equal(out.error, null);
  assert.deepEqual(out.styles, {
    '0:0': { link: 'https://example.com' },
    '0:1': { link: '#Sheet1!C7' },
    '1:1': { link: '#Sheet1!C7' },
    '1:0': {}, // cleared: link removed (empty style, no link key)
  });
  assert.deepEqual(out.formatTouched.sort(), ['0:0', '0:1', '1:0', '1:1']);
});

test('invalid link in setStyle is reported as a script error', () => {
  const out = runScriptSource(
    'sheet.getRange("A1").setStyle({ link: "ftp://nope" });',
    snapshot(),
  );
  assert.notEqual(out.error, null);
});
