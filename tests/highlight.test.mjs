/**
 * tests/highlight.test.mjs
 *
 * Behavioural tests for the tiny JS syntax highlighter. Output is
 * HTML: everything must be escaped, tokens wrapped in spans.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlightJavaScript } from '../src/core/highlight.js';

test('empty and non-string input yield empty string', () => {
  assert.equal(highlightJavaScript(''), '');
  assert.equal(highlightJavaScript(null), '');
  assert.equal(highlightJavaScript(undefined), '');
});

test('keywords get tok-keyword, identifiers tok-ident', () => {
  const html = highlightJavaScript('const foo = 1;');
  assert.match(html, /<span class="tok-keyword">const<\/span>/);
  assert.match(html, /<span class="tok-ident">foo<\/span>/);
});

test('numbers get tok-number', () => {
  const html = highlightJavaScript('let x = 42;');
  assert.match(html, /<span class="tok-number">42<\/span>/);
});

test('literals are highlighted as numbers', () => {
  const html = highlightJavaScript('a = true; b = null;');
  assert.match(html, /<span class="tok-number">true<\/span>/);
  assert.match(html, /<span class="tok-number">null<\/span>/);
});

test('quoted strings get tok-string', () => {
  // spans end at the closing quote — trailing ';' is plain text
  assert.match(highlightJavaScript("s = 'hi';"), /<span class="tok-string">'hi'<\/span>;/);
  assert.match(highlightJavaScript('s = "hi";'), /<span class="tok-string">"hi"<\/span>;/);
});

test('template literals get tok-string', () => {
  assert.match(highlightJavaScript('s = `a${b}c`;'), /<span class="tok-string">`a\$\{b\}c`<\/span>;/);
});

test('comments get tok-comment', () => {
  assert.match(highlightJavaScript('// note\nx();'), /<span class="tok-comment">\/\/ note<\/span>/);
  assert.match(highlightJavaScript('/* note */\nx();'), /<span class="tok-comment">\/\* note \*\/<\/span>/);
});

test('all text is HTML-escaped', () => {
  const html = highlightJavaScript('const s = "<b>&</b>"; if (a < b && c > d) {}');
  assert.ok(!html.includes('<b>'), 'raw tags must not survive');
  assert.match(html, /&lt;b&gt;&amp;&lt;\/b&gt;/);
  // spans split the comparison, so check the escapes individually
  assert.match(html, /<\/span> &lt; /);
  assert.match(html, /&amp;&amp;/);
  assert.match(html, / &gt; /);
});

test('a quote never leaks: strings hide keywords', () => {
  // 'return' inside a string must be tok-string, not tok-keyword
  const html = highlightJavaScript("s = 'return';");
  assert.match(html, /<span class="tok-string">'return'<\/span>;/);
  assert.ok(!/tok-keyword/.test(html.split('</span>')[1] ?? ''), 'no keyword span after the string');
});

test('division is not mistaken for a regex', () => {
  const html = highlightJavaScript('x = a / b;');
  // '/' between identifiers should be plain punctuation, no tok-string
  assert.ok(!html.includes('tok-string'));
});

test('regex after keywords is highlighted as string', () => {
  const html = highlightJavaScript('return /ab+c/g;');
  assert.match(html, /<span class="tok-string">\/ab\+c\/g<\/span>;/);
});

test('numbers with exponents and hex', () => {
  const html = highlightJavaScript('x = 1.5e3; y = 0xff;');
  assert.match(html, /<span class="tok-number">1\.5e3<\/span>/);
  assert.match(html, /<span class="tok-number">0xff<\/span>/);
});

test('escapes & < > inside strings but leaves quotes as-is', () => {
  // escapeHtml covers & < > only — quotes are safe inside element text
  const html = highlightJavaScript("s = 'a && b';");
  assert.match(html, /<span class="tok-string">'a &amp;&amp; b'<\/span>/);
});

test('multi-line source keeps newlines as-is', () => {
  const html = highlightJavaScript('const a = 1;\nconst b = 2;');
  assert.ok(html.includes('\n'), 'newline preserved between tokens');
});
