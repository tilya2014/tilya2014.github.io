/**
 * tests/zipFile.test.mjs — round-trips and abuse guards for the zip layer.
 * Run with: node --test tests/  (from vue-spreadsheet/)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeZip, decodeZip, decodeJson, MAX_ENTRIES } from '../src/core/zipFile.js';

const txt = (bytes) => new TextDecoder().decode(bytes);

test('round-trips text entries', () => {
  const bytes = encodeZip([
    { name: 'manifest.json', data: JSON.stringify({ a: 1 }) },
    { name: 'sheets/sheet-0.csv', data: 'a,b\r\n1,2\r\n' },
  ]);
  const entries = decodeZip(bytes);
  assert.equal(txt(entries.get('manifest.json')), '{"a":1}');
  assert.equal(txt(entries.get('sheets/sheet-0.csv')), 'a,b\r\n1,2\r\n');
});

test('round-trips unicode and binary-ish content', () => {
  const text = 'Ünïcödé — ôòmè — 中文 — \ud83d\ude00'.repeat(20);
  const binary = new Uint8Array(256).map((_, i) => (i * 7) % 256); // includes 0x00..0xff
  const bytes = encodeZip([
    { name: 'unicode.txt', data: text },
    { name: 'bin.dat', data: binary },
  ]);
  const entries = decodeZip(bytes);
  assert.equal(txt(entries.get('unicode.txt')), text);
  assert.deepEqual(entries.get('bin.dat'), binary);
});

test('round-trips empty content', () => {
  const entries = decodeZip(encodeZip([{ name: 'empty.csv', data: '' }]));
  assert.equal(txt(entries.get('empty.csv')), '');
});

test('rejects empty file lists and non-zip bytes', () => {
  assert.throws(() => encodeZip([]), /no files/);
  assert.throws(() => encodeZip([{ name: '', data: 'x' }]), /name/);
  assert.throws(() => decodeZip(new Uint8Array([1, 2, 3])), /not a valid/i);
});

test('rejects entry counts beyond the guard', () => {
  const many = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }));
  assert.throws(() => decodeZip(encodeZip(many)), /too many entries/i);
});

test('decodeJson parses, and reports missing/invalid entries clearly', () => {
  const entries = decodeZip(encodeZip([{ name: 'a.json', data: '{"x": 1}' }]));
  assert.deepEqual(decodeJson(entries, 'a.json'), { x: 1 });
  assert.throws(() => decodeJson(entries, 'b.json'), /missing/i);

  const bad = decodeZip(encodeZip([{ name: 'bad.json', data: '{oops' }]));
  assert.throws(() => decodeJson(bad, 'bad.json'), /not valid JSON/);
});
