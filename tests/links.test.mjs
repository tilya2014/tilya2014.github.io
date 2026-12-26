import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLink, isExternalLink, detectLink,
  parseInternalAnchor, parseInternalRef,
} from '../src/core/links.js';

/* --- normalizeLink ------------------------------------------------- */

test('normalizeLink clears null/empty/whitespace input', () => {
  assert.equal(normalizeLink(null), null);
  assert.equal(normalizeLink(undefined), null);
  assert.equal(normalizeLink(''), null);
  assert.equal(normalizeLink('   '), null);
});

test('normalizeLink accepts external URLs, mailto and anchors', () => {
  assert.equal(normalizeLink('https://example.com'), 'https://example.com');
  assert.equal(normalizeLink('  http://a.b/c?d=e  '), 'http://a.b/c?d=e');
  assert.equal(normalizeLink('mailto:a@b.c'), 'mailto:a@b.c');
  assert.equal(normalizeLink('#Sheet1!A1'), '#Sheet1!A1');
  assert.equal(normalizeLink('#'), '#'); // bare anchor passes through
});

test('normalizeLink throws on garbage', () => {
  assert.throws(() => normalizeLink('ftp://x'), TypeError);
  assert.throws(() => normalizeLink('example.com'), TypeError);
  assert.throws(() => normalizeLink(42), TypeError);
  assert.throws(() => normalizeLink('javascript:alert(1)'), TypeError);
});

test('isExternalLink distinguishes schemes from anchors', () => {
  assert.equal(isExternalLink('https://x'), true);
  assert.equal(isExternalLink('mailto:a@b'), true);
  assert.equal(isExternalLink('#A1'), false);
  assert.equal(isExternalLink(null), false);
});

/* --- detectLink ---------------------------------------------------- */

test('detectLink matches only whole-text URLs and anchors', () => {
  assert.equal(detectLink('https://x.com'), 'https://x.com');
  assert.equal(detectLink('  https://x.com  '), 'https://x.com');
  assert.equal(detectLink('#Sheet1!B2'), '#Sheet1!B2');
  // text merely containing a URL stays plain
  assert.equal(detectLink('go https://x.com'), null);
  assert.equal(detectLink('plain text'), null);
  assert.equal(detectLink('#bogus!!'), null);
  assert.equal(detectLink(''), null);
  assert.equal(detectLink(123), null);
});

/* --- parseInternalAnchor / parseInternalRef ------------------------ */

test('parseInternalAnchor handles cell, range, sheet and quoted names', () => {
  assert.deepEqual(parseInternalAnchor('A1'), {
    sheetName: null, row: 0, col: 0, bottomRow: 0, rightCol: 0,
  });
  assert.deepEqual(parseInternalAnchor('a1:b5'), {
    sheetName: null, row: 0, col: 0, bottomRow: 4, rightCol: 1,
  });
  assert.deepEqual(parseInternalAnchor('Sheet1!C7'), {
    sheetName: 'Sheet1', row: 6, col: 2, bottomRow: 6, rightCol: 2,
  });
  assert.deepEqual(parseInternalAnchor("'Sheet 2'!B3:D4"), {
    sheetName: 'Sheet 2', row: 2, col: 1, bottomRow: 3, rightCol: 3,
  });
  // bare long token (letters+digits, >3 letters) names a sheet, not a cell ref
  assert.deepEqual(parseInternalAnchor('Data1'), {
    sheetName: 'Data1', row: 0, col: 0, bottomRow: 0, rightCol: 0,
  });
  // bare token with NO digits never matches (not a valid cell ref either)
  assert.equal(parseInternalAnchor('Data'), null);
  // exactly 3 letters IS a cell ref (XFE-ish territory stops at XFD)
  assert.deepEqual(parseInternalAnchor('xfd12'), {
    sheetName: null, row: 11, col: 16383, bottomRow: 11, rightCol: 16383,
  });
});

test('parseInternalAnchor rejects malformed anchors', () => {
  assert.equal(parseInternalAnchor('1A'), null);
  assert.equal(parseInternalAnchor('A'), null);
  assert.equal(parseInternalAnchor('A1:B'), null);
  assert.equal(parseInternalAnchor(''), null);
});

test('parseInternalRef requires the leading #', () => {
  assert.notEqual(parseInternalRef('#A1'), null);
  assert.equal(parseInternalRef('A1'), null);
  assert.equal(parseInternalRef('#'), null);
  assert.equal(parseInternalRef(null), null);
});
