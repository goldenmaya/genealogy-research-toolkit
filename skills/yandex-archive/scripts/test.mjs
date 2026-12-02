// Offline tests with synthetic ids only: node test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseArchiveUrl, parseRange, imageInfo, atomicWrite, loadManifest, saveManifest, upsertScan, redactUrl, baseName, ToolError,
} from './lib.mjs';

const CASE = '0a1b2c3d-1111-4222-8333-444455556666';

test('parseArchiveUrl', () => {
  assert.deepEqual(parseArchiveUrl(`https://yandex.ru/archive/catalog/${CASE}/95`), { caseId: CASE, scan: 95 });
  assert.deepEqual(parseArchiveUrl(`https://yandex.ru/archive/catalog/${CASE.toUpperCase()}`), { caseId: CASE, scan: null });
  assert.throws(() => parseArchiveUrl('http://yandex.ru/archive/catalog/' + CASE), ToolError);
  assert.throws(() => parseArchiveUrl('https://evil.example/archive/catalog/' + CASE), ToolError);
  assert.throws(() => parseArchiveUrl('https://yandex.ru/archive/catalog/not-a-uuid/1'), ToolError);
});

test('parseRange', () => {
  assert.deepEqual(parseRange('95'), [95]);
  assert.deepEqual(parseRange('95-97'), [95, 96, 97]);
  assert.deepEqual(parseRange('100-101, 95,96,95'), [95, 96, 100, 101]);
  assert.throws(() => parseRange('5-3'), ToolError);
  assert.throws(() => parseRange('0'), ToolError);
  assert.throws(() => parseRange('a'), ToolError);
});

function fakeJpeg(w, h) {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}

test('imageInfo JPEG / PNG / errors', () => {
  assert.deepEqual(imageInfo(fakeJpeg(5573, 4418)), { format: 'jpeg', width: 5573, height: 4418 });
  const png = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.writeUInt32BE(1234, 16); png.writeUInt32BE(567, 20);
  assert.deepEqual(imageInfo(png), { format: 'png', width: 1234, height: 567 });
  assert.throws(() => imageInfo(Buffer.from('hello world')), ToolError);
  assert.throws(() => imageInfo(Buffer.from([0xff, 0xd8, 0x00])), ToolError);
});

test('atomicWrite + manifest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yadl-test-'));
  const f = path.join(dir, 'a.bin');
  await atomicWrite(f, Buffer.from('one'));
  await assert.rejects(atomicWrite(f, Buffer.from('two')), (e) => e.code === 'exists');
  assert.equal(await fs.readFile(f, 'utf8'), 'one');
  await atomicWrite(f, Buffer.from('two'), { overwrite: true });
  assert.equal(await fs.readFile(f, 'utf8'), 'two');
  assert.deepEqual((await fs.readdir(dir)).filter((n) => n.endsWith('.tmp')), []);

  const mf = path.join(dir, 'manifest.json');
  const m = await loadManifest(mf);
  upsertScan(m, { case_id: CASE, scan: 96, x: 1 });
  upsertScan(m, { case_id: CASE, scan: 95, x: 1 });
  upsertScan(m, { case_id: CASE, scan: 96, x: 2 });
  await saveManifest(mf, m);
  const back = await loadManifest(mf);
  assert.deepEqual(back.scans.map((s) => [s.scan, s.x]), [[95, 1], [96, 2]]);
  await fs.writeFile(mf, '{bad');
  await assert.rejects(loadManifest(mf), ToolError);
  await fs.rm(dir, { recursive: true });
});

test('redactUrl hides secrets', () => {
  const r = redactUrl('https://yandex.ru/archive/api/image?id=abc&type=preview&sign=SECRET&ts=1');
  assert.ok(!r.includes('SECRET'));
  assert.ok(r.includes('id=abc') && r.includes('type=preview'));
});

test('baseName', () => {
  assert.equal(baseName(CASE, 95), '0a1b2c3d-scan-0095');
});

import { classifyRequests, checkBlocking } from './lib.mjs';
test('classifyRequests picks this node preview + markup, never original', () => {
  const N = '0f0e0d0c-aaaa-4bbb-8ccc-ddddeeeeffff';
  const reqs = [
    { id: '1', url: `https://yandex.ru/archive/api/image?id=${N}&type=thumb`, status: 200, done: true },
    { id: '2', url: `https://yandex.ru/archive/api/image?id=${N}&type=preview`, status: 200, done: true },
    { id: '3', url: `https://yandex.ru/archive/api/structuredMarkup?id=${N}`, status: 200, done: true },
    { id: '4', url: `https://yandex.ru/archive/api/image?id=${N}&type=original&expires=1&sign=x`, status: 200, done: true },
    { id: '5', url: `https://yandex.ru/archive/api/image?id=other&type=preview`, status: 200, done: true },
  ];
  const c = classifyRequests(reqs, N);
  assert.equal(c.preview.id, '2'); assert.equal(c.markup.id, '3');
  assert.equal(classifyRequests(reqs.slice(3), N).preview, null);
  assert.equal(classifyRequests([{ ...reqs[1], done: false }], N).preview, null);
});
test('checkBlocking', () => {
  checkBlocking([{ url: 'https://yastatic.net/x/plus.svg', status: 404 }, { url: 'https://mc.yandex.ru/watch/1', status: 403 }]);
  assert.throws(() => checkBlocking([{ url: 'https://yandex.ru/archive/api/image?id=a&type=preview', status: 429 }]), (e) => e.code === 'blocked');
  assert.throws(() => checkBlocking([{ url: 'https://yandex.ru/archive/catalog/x/1', status: 403 }]), (e) => e.code === 'blocked');
  assert.throws(() => checkBlocking([{ url: 'https://yandex.ru/showcaptcha?retpath=x', status: 200 }]), (e) => e.code === 'captcha');
});

import { findViewerOriginal } from './lib.mjs';
test('findViewerOriginal + redaction of signed URL', () => {
  const N = 'n1';
  const reqs = [
    { id: '1', url: `https://yandex.ru/archive/api/image?id=${N}&type=preview`, status: 200, done: true },
    { id: '2', url: `https://yandex.ru/archive/api/image?id=other&type=original&expires=9&sign=S1`, status: 200, done: true },
    { id: '3', url: `https://yandex.ru/archive/api/image?id=${N}&type=original&expires=9&sign=SECRET`, status: 200, done: true },
  ];
  assert.equal(findViewerOriginal(reqs, N).id, '3');
  assert.equal(findViewerOriginal(reqs.slice(0, 2), N), null);
  const red = redactUrl(reqs[2].url);
  assert.ok(!red.includes('SECRET') && !red.includes('expires=9'));
});

import { viewerGrantDone, apiSummary } from './lib.mjs';
test('viewerGrantDone / apiSummary mask', () => {
  assert.equal(viewerGrantDone([{ url: 'https://yandex.ru/archive/api/image-grant', status: 200, done: true }]), true);
  assert.equal(viewerGrantDone([{ url: 'https://yandex.ru/archive/api/image-grant', status: 200, done: false }]), false);
  const s = apiSummary([{ method: 'GET', url: 'https://yandex.ru/archive/api/image?id=a&type=original&sign=SECRET&expires=1', status: 200, done: true }]).join();
  assert.ok(s.includes('type=original') && !s.includes('SECRET') && !s.includes('expires'));
});

import { requestLabel } from './lib.mjs';
test('requestLabel drops signature params', () => {
  assert.equal(requestLabel('https://yandex.ru/archive/api/image?id=a&type=original&expires=1&sign=S'), 'https://yandex.ru/archive/api/image?id=a&type=original');
});

import { scanFiles, IMAGES_DIR, OCR_DIR } from './lib.mjs';
test('scanFiles keeps images apart from OCR; --no-ocr drops OCR', () => {
  const f = scanFiles(baseName(CASE, 95), 'jpg', { markup: true, text: true });
  assert.equal(f.image, `${IMAGES_DIR}/0a1b2c3d-scan-0095.jpg`);
  assert.equal(f.markup_json, `${OCR_DIR}/0a1b2c3d-scan-0095.structuredMarkup.json`);
  assert.equal(f.ocr_txt, `${OCR_DIR}/0a1b2c3d-scan-0095.ocr.txt`);
  assert.notEqual(path.dirname(f.image), path.dirname(f.ocr_txt));
  assert.ok(!f.image.startsWith(OCR_DIR + '/') && !f.ocr_txt.startsWith(IMAGES_DIR + '/'));
  assert.deepEqual(scanFiles('b', 'png', { markup: true, text: true, ocr: false }), { image: `${IMAGES_DIR}/b.png`, markup_json: null, ocr_txt: null });
  assert.deepEqual(scanFiles('b', 'jpg'), { image: `${IMAGES_DIR}/b.jpg`, markup_json: null, ocr_txt: null });
});
