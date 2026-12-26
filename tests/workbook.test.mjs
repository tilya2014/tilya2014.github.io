/**
 * tests/workbook.test.mjs
 *
 * Tests for core/workbook.js — workbook/sheet management.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbook, addSheet, setActiveSheet } from '../src/core/workbook.js';

test('setActiveSheet returns true and switches activeId for a known sheet', () => {
  const book = createWorkbook(5, 5);
  addSheet(book, 'Other');
  const otherId = book.sheets[1].id;
  assert.equal(setActiveSheet(book, otherId), true);
  assert.equal(book.activeId, otherId);
});

test('setActiveSheet returns false and keeps the active sheet for an unknown id', () => {
  const book = createWorkbook(5, 5);
  const active = book.activeId;
  assert.equal(setActiveSheet(book, 'no-such-id'), false);
  assert.equal(book.activeId, active);
});
