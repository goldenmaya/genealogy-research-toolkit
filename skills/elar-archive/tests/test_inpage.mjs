// Tests for the pure helpers of elar_inpage.js (synthetic values only).
// Run: node skills/elar-archive/tests/test_inpage.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ElarCore: C } = require('../scripts/elar_inpage.js');

test('levelSize and grid', () => {
  assert.equal(C.levelSize(10725, 14, 14), 10725);
  assert.equal(C.levelSize(10725, 14, 13), 5363);
  assert.equal(C.levelSize(16384, 14, 13), 8192);
  assert.equal(C.levelSize(16384, 14, 10), 1024);
  assert.throws(() => C.levelSize(100, 7, 8));
  assert.equal(C.maxLevelFor(16384), 14);
  assert.equal(C.maxLevelFor(16385), 15);
  assert.deepEqual(C.grid(5363, 8192, 800), { cols: 7, rows: 11 });
  assert.deepEqual(C.grid(800, 801, 800), { cols: 1, rows: 2 });
});

test('expectedExtent with overlap', () => {
  // 3 tiles of 800 over 2000 px, overlap 1
  assert.equal(C.expectedExtent(2000, 800, 1, 0, 3), 801);
  assert.equal(C.expectedExtent(2000, 800, 1, 1, 3), 802);
  assert.equal(C.expectedExtent(2000, 800, 1, 2, 3), 401);
  assert.equal(C.expectedExtent(500, 800, 1, 0, 1), 500);
});

test('layout removes overlap and places tiles without gaps', () => {
  const L = C.layout([801, 802, 401], [801, 200], 1);
  assert.equal(L.width, 2000);
  assert.equal(L.height, 999);
  assert.deepEqual(L.dx, [0, 799, 1599]);
  assert.deepEqual(L.dy, [0, 799]);
  // every tile's net area starts right where the previous one ended
  for (let i = 1; i < L.dx.length; i++) assert.equal(L.dx[i] + 1, L.dx[i - 1] + (i - 1 > 0 ? 1 : 0) + L.cx[i - 1]);
  const one = C.layout([500], [700], 1);
  assert.deepEqual([one.width, one.height, one.dx, one.dy], [500, 700, [0], [0]]);
});

test('layout covers exactly the canvas (pixel ownership simulation)', () => {
  const colW = [801, 802, 802, 563];
  const rowH = [801, 192];
  const L = C.layout(colW, rowH, 1);
  const cover = new Uint8Array(L.width);
  colW.forEach((w, x) => { for (let i = 0; i < w; i++) { const p = L.dx[x] + i; if (p >= 0 && p < L.width) cover[p] = 1; else assert.fail('tile pixel outside canvas'); } });
  assert.ok(cover.every((v) => v === 1));
});

function fakeJpeg(w, h) {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
    0xff, 0xdb, 0x00, 0x04, 0, 0,
    0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
}

test('jpegSize', () => {
  assert.deepEqual(C.jpegSize(fakeJpeg(801, 192)), { width: 801, height: 192 });
  // the site's short Russian text error ('Error getting data') instead of an image
  assert.equal(C.jpegSize(new TextEncoder().encode('Ошибка получения данных')), null);
  assert.equal(C.jpegSize(Uint8Array.from([0xff, 0xd8])), null);
  assert.equal(C.jpegSize(null), null);
});

test('outputName', () => {
  // viewer item text as on the site (Russian 'Fond 1\\Inventory 2\\Case 3\\<file>')
  assert.equal(C.outputName('Фонд 1\\Опись 2\\Дело 3\\Ф1Оп2Д3_0007.jpg', 7), 'Ф1Оп2Д3_0007.jpg');
  assert.equal(C.outputName('a/b/scan.tif', 1), 'scan.jpg');
  assert.equal(C.outputName('bad:name?.jpg', 1), 'bad_name_.jpg');
  assert.equal(C.outputName('', 12), 'file_0012.jpg');
  assert.equal(C.outputName('ignored.jpg', 5, { prefix: 'case_', pad: 3 }), 'case_005.jpg');
});

test('singleTileSize and jpegComplete', () => {
  assert.equal(C.singleTileSize(5362, 8191), 8192);
  assert.equal(C.singleTileSize(5001, 8192), 8192);
  assert.equal(C.singleTileSize(8193, 100), 16384);
  assert.equal(C.singleTileSize(0, 0), 1);
  assert.equal(C.jpegComplete(fakeJpeg(10, 10)), true);
  assert.equal(C.jpegComplete(Uint8Array.from([...fakeJpeg(10, 10), 0, 0])), true);
  assert.equal(C.jpegComplete(fakeJpeg(10, 10).slice(0, -2)), false);
  assert.equal(C.jpegComplete(null), false);
});

test('indexRange', () => {
  assert.deepEqual(C.indexRange(0, 2, 10), [0, 1, 2]);
  assert.deepEqual(C.indexRange(8, null, 10), [8, 9]);
  assert.deepEqual(C.indexRange(null, 50, 3), [0, 1, 2]);
  assert.deepEqual(C.indexRange(5, 4, 10), []);
});

test('classifyBody', () => {
  const enc = (t) => new TextEncoder().encode(t);
  assert.equal(C.classifyBody(fakeJpeg(1, 1), 'image/jpeg'), 'jpeg');
  assert.equal(C.classifyBody(fakeJpeg(1, 1), 'text/html'), 'jpeg');   // bytes decide, not the label
  assert.equal(C.classifyBody(enc('  <!DOCTYPE html><html><body>x</body></html>'), 'text/html'), 'html');
  assert.equal(C.classifyBody(enc('<html lang="ru"><head></head></html>'), ''), 'html');
  // the site's short Russian text error ('Error getting data'), even when labelled text/html
  assert.equal(C.classifyBody(enc('Ошибка получения данных'), 'text/html; charset=utf-8'), 'text');
  assert.equal(C.classifyBody(enc('error'), ''), 'text');
  assert.equal(C.classifyBody(Uint8Array.from([0, 1, 2, 3]), 'application/octet-stream'), 'other');
  assert.equal(C.classifyBody(new Uint8Array(0), ''), 'other');
});

test('meanAbsDiff', () => {
  const a = Uint8ClampedArray.from([10, 10, 10, 255, 20, 20, 20, 255]);
  const b = Uint8ClampedArray.from([13, 13, 13, 0, 20, 20, 20, 0]);
  assert.equal(C.meanAbsDiff(a, b), 1.5);           // alpha ignored; (3 + 0) / 2
  assert.equal(C.meanAbsDiff(a, a), 0);
  assert.equal(C.meanAbsDiff(Uint8ClampedArray.from([0, 0, 3, 0]), Uint8ClampedArray.from([0, 0, 0, 0])), 1);
  assert.throws(() => C.meanAbsDiff(a, b.slice(0, 4)));
  assert.throws(() => C.meanAbsDiff(new Uint8ClampedArray(0), new Uint8ClampedArray(0)));
});

test('suggestNative', () => {
  // values like the first site tested: 14 an upscale (about 0.7), 13 with detail, 12 more
  assert.deepEqual(C.suggestNative([{ level: 12, score: 4.6 }, { level: 13, score: 1.8 }, { level: 14, score: 0.7 }]),
    { suggestedNative: 13, threshold: 1, ambiguous: false });
  assert.equal(C.suggestNative([{ level: 13, score: 1.8 }, { level: 12, score: 4.6 }]).suggestedNative, 13);
  assert.equal(C.suggestNative([{ level: 14, score: 0.6 }]).suggestedNative, null);
  assert.equal(C.suggestNative([{ level: 13, score: 1.1 }, { level: 14, score: 0.7 }]).ambiguous, true);
  assert.equal(C.suggestNative([{ level: 13, score: 1.8 }, { level: 14, score: null }]).suggestedNative, 13);
  assert.equal(C.suggestNative([{ level: 13, score: 2.5 }, { level: 14, score: 1.6 }], 2).suggestedNative, 13);
});
