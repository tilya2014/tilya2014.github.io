/**
 * tests/formatCode.test.mjs
 *
 * Behavioural tests for the dependency-free JS formatter.
 * The formatter only re-indents; it must never touch string,
 * template-literal, comment or regex content.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatJavaScript } from '../src/core/formatCode.js';

test('indents one level per open bracket', () => {
  const src = 'if(a){\nb=1;\n}';
  assert.equal(formatJavaScript(src), 'if(a){\n  b=1;\n}\n');
});

test('handles nested blocks and } else {', () => {
  const src = 'if(a){\nx=1;\n} else {\ny=2;\n}\nz();';
  assert.equal(
    formatJavaScript(src),
    'if(a){\n  x=1;\n} else {\n  y=2;\n}\nz();\n',
  );
});

test('collapses runs of blank lines to one', () => {
  assert.equal(formatJavaScript('a=1;\n\n\n\n\nb=2;'), 'a=1;\n\nb=2;\n');
});

test('strips leading/trailing blank lines, ends with one newline', () => {
  assert.equal(formatJavaScript('\n\na=1;\n\n\n'), 'a=1;\n');
});

test('empty and whitespace-only input yields empty string', () => {
  assert.equal(formatJavaScript(''), '');
  assert.equal(formatJavaScript('   \n  \n'), '');
});

test('non-string input is passed through', () => {
  assert.equal(formatJavaScript(42), 42);
  assert.equal(formatJavaScript(null), null);
});

test('braces inside strings do not affect depth', () => {
  const src = "if(a){\ns='}';\n}";
  assert.equal(formatJavaScript(src), "if(a){\n  s='}';\n}\n");
});

test('braces inside line comments do not affect depth', () => {
  const src = 'if(a){ // }\nx=1;\n}';
  assert.equal(formatJavaScript(src), 'if(a){ // }\n  x=1;\n}\n');
});

test('braces inside block comments do not affect depth', () => {
  const src = 'if(a){\n/* } */\nx=1;\n}';
  assert.equal(formatJavaScript(src), 'if(a){\n  /* } */\n  x=1;\n}\n');
});

test('braces inside regex literals do not affect depth', () => {
  const src = 'if(a){\ns.replace(/[}]/, "x");\n}';
  assert.equal(formatJavaScript(src), 'if(a){\n  s.replace(/[}]/, "x");\n}\n');
});

test('multi-line block comment lines are protected verbatim', () => {
  const src = 'function f(){\n/* one\n   two\n*/\nreturn 1;\n}';
  const out = formatJavaScript(src);
  assert.ok(out.includes('   two\n'), 'inner comment line kept verbatim');
  assert.ok(out.includes('  return 1;'), 'code after comment re-indented');
});

test('multi-line template literal content is protected verbatim', () => {
  const src = 'const s = `line1\n  ${x}\nline3`;\ny();';
  const out = formatJavaScript(src);
  assert.ok(out.includes('  ${x}'), 'template interpolation line untouched');
  assert.ok(out.includes('y();'), 'code after template at depth 0');
});

test('tabs in source select the tab indent unit', () => {
  const src = 'function g(){\n\treturn 1;\n}';
  assert.equal(formatJavaScript(src), 'function g(){\n\treturn 1;\n}\n');
});

test('options.indent overrides the detected unit', () => {
  assert.equal(formatJavaScript('if(a){\nx=1;\n}', { indent: '    ' }), 'if(a){\n    x=1;\n}\n');
});

test('formatting is idempotent', () => {
  const src = 'function f(a){\nif(a){ // check\nreturn `x${a}y`;\n}\nreturn null;\n}\nf(1);';
  const once = formatJavaScript(src);
  assert.equal(formatJavaScript(once), once);
});

test('CRLF input is normalised to LF', () => {
  assert.equal(formatJavaScript('if(a){\r\nx=1;\r\n}'), 'if(a){\n  x=1;\n}\n');
});

test('realistic snippet formats sanely', () => {
  const src = [
    'function totals(rows){',
    'const out = {};',
    'for(const r of rows){',
    'out[r.k] = (out[r.k] || 0) + r.v;',
    '}',
    'return out;',
    '}',
  ].join('\n');
  const expected = [
    'function totals(rows){',
    '  const out = {};',
    '  for(const r of rows){',
    '    out[r.k] = (out[r.k] || 0) + r.v;',
    '  }',
    '  return out;',
    '}',
    '',
  ].join('\n');
  assert.equal(formatJavaScript(src), expected);
});
