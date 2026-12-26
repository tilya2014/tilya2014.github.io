/**
 * tests/jsonTable.test.mjs
 *
 * Unit tests for core/jsonTable.js (JSON array -> string grid).
 * Run with: node --test tests/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonToGrid } from '../src/core/jsonTable.js';

test('array of objects becomes header + rows', () => {
  const grid = jsonToGrid('[{"a":1,"b":2},{"a":3,"b":4}]');
  assert.deepEqual(grid, [
    ['a', 'b'],
    ['1', '2'],
    ['3', '4'],
  ]);
});

test('missing fields become empty cells', () => {
  const grid = jsonToGrid('[{"a":1},{"b":2}]');
  assert.deepEqual(grid, [
    ['a', 'b'],
    ['1', ''],
    ['', '2'],
  ]);
});

test('columns are the union of fields in first-seen order', () => {
  const grid = jsonToGrid('[{"b":1},{"a":2,"b":3,"c":4}]');
  assert.deepEqual(grid[0], ['b', 'a', 'c']);
});

test('nested objects use dotted headers', () => {
  const grid = jsonToGrid('[{"id":1,"address":{"city":"NYC","geo":{"lat":40}}}]');
  assert.deepEqual(grid, [
    ['id', 'address.city', 'address.geo.lat'],
    ['1', 'NYC', '40'],
  ]);
});

test('nested arrays flatten with dotted indices', () => {
  const grid = jsonToGrid('[{"tags":["x","y"]}]');
  assert.deepEqual(grid, [
    ['tags.0', 'tags.1'],
    ['x', 'y'],
  ]);
});

test('array-of-objects values flatten per item', () => {
  const grid = jsonToGrid('[{"items":[{"n":1},{"n":2}]}]');
  assert.deepEqual(grid, [
    ['items.0.n', 'items.1.n'],
    ['1', '2'],
  ]);
});

test('null, empty objects and empty arrays contribute nothing', () => {
  const grid = jsonToGrid('[{"a":null,"o":{},"arr":[]},{"a":"x"}]');
  assert.deepEqual(grid, [
    ['a'],
    [''],
    ['x'],
  ]);
});

test('booleans and numbers stringify; strings pass through', () => {
  const grid = jsonToGrid('[{"ok":true,"n":3.5,"s":"hi"}]');
  assert.deepEqual(grid, [
    ['ok', 'n', 's'],
    ['true', '3.5', 'hi'],
  ]);
});

test('primitive rows land in the unnamed column', () => {
  const grid = jsonToGrid('["a","b"]');
  assert.deepEqual(grid, [
    [''],
    ['a'],
    ['b'],
  ]);
});

test('array rows get index-keyed columns', () => {
  const grid = jsonToGrid('[[1,2],[3,4]]');
  assert.deepEqual(grid, [
    ['0', '1'],
    ['1', '2'],
    ['3', '4'],
  ]);
});

test('empty array yields an empty grid', () => {
  assert.deepEqual(jsonToGrid('[]'), []);
});

test('invalid JSON throws a human-readable error', () => {
  assert.throws(() => jsonToGrid('{oops'), /Invalid JSON/);
});

test('non-array root throws a human-readable error', () => {
  assert.throws(() => jsonToGrid('{"a":1}'), /Expected a JSON array/);
  assert.throws(() => jsonToGrid('42'), /Expected a JSON array/);
});
