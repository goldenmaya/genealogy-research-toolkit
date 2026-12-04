// Tests for the browser part of elar_inpage.js (run, stopAfterSave, hard stops,
// resume bookkeeping, level probe) against a fake ELAR page: fake DOM buttons,
// DevExpress combo box, Seadragon tile source, fetch and canvas. Synthetic
// names and ids only. The real site is not involved.
// Run: node skills/elar-archive/tests/test_run.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const INPAGE = readFileSync(join(HERE, '..', 'scripts', 'elar_inpage.js'), 'utf8');
const FAST = { pollMs: 1, settleMs: 1, retryBaseMs: 1, failPauseMs: 1, tileRetries: 1 };

function fakeJpeg(w, h) {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
    0xff, 0xdb, 0x00, 0x04, 0, 0,
    0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
}

function response(bytes, contentType, status = 200) {
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => (k === 'content-type' ? contentType : null) },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

/**
 * A fake ELAR page with n files. The viewer's buttons switch the selected
 * index a moment after the click; the tile source follows at once. `serve`
 * answers a tile request: (q, st) -> response; by default the whole level
 * image (long side 8192 at level 13) for the file shown, a text error otherwise.
 */
function page(n, serve) {
  const st = { sel: 0, downloads: [], requests: 0, switchDelay: 1, frozen: false };
  const go = (to) => ({ click() {
    if (st.frozen) return;
    setTimeout(() => { st.sel = Math.max(0, Math.min(n - 1, to())); }, st.switchDelay);
  } });
  const buttons = {
    ForwardBtn: go(() => st.sel + 1), BackBtn: go(() => st.sel - 1),
    ToFirstFileBtn: go(() => 0), ToLastBtn: go(() => n - 1),
  };
  const comboEl = { id: 'x_storageViewerControl_FilesDropDownList', offsetParent: {} };
  globalThis.document = {
    querySelector(sel) {
      const m = /_storageViewerControl_(\w+)/.exec(sel);
      if (!m) return null;
      return m[1] === 'FilesDropDownList' ? comboEl : buttons[m[1]] || null;
    },
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, click() { st.downloads.push(this.download); }, remove() {} }),
    body: { appendChild() {} },
  };
  const combo = {
    GetItemCount: () => n,
    GetSelectedIndex: () => st.sel,
    GetItem: (i) => ({ text: 'F\\I\\C\\X_' + String(i).padStart(4, '0') + '.jpg' }),
  };
  globalThis.ASPxClientControl = { GetControlCollection: () => ({ Get: () => combo }) };
  globalThis.location = { href: 'https://archive.example.invalid/Pages/StorageFiles/StorageFilesList.aspx?x=1' };
  globalThis.seadragonviewer = { source: {
    dimensions: { x: 10001, y: 16384 }, maxLevel: 14, tileSize: 800, tileOverlap: 1,
    getTileUrl: () => '/Pages/ImageFile.ashx?id=fid-' + st.sel,
  } };
  const dflt = (q) => (q.id === 'fid-' + st.sel
    ? response(fakeJpeg(5001, 8192), 'image/jpeg')
    : response(new TextEncoder().encode('error getting data'), 'text/plain'));
  globalThis.fetch = async (url) => {
    st.requests++;
    const q = Object.fromEntries(new URL(url, location.href).searchParams);
    return (serve || dflt)(q, st, dflt);
  };
  delete globalThis.__elarDL; delete globalThis.ElarDL;
  new Function(INPAGE)();
  return st;
}

const DL = () => globalThis.ElarDL;
const S = () => globalThis.__elarDL;
const finish = () => S().promise;

test('a plain run saves every file in viewer order', async () => {
  const st = page(3);
  assert.equal(DL().start({ level: 13, ...FAST }), 'started');
  await finish();
  const s = DL().status();
  assert.equal(s.status, 'done');
  assert.equal(s.done, 3);
  assert.equal(s.total, 3);
  assert.deepEqual(st.downloads, ['X_0000.jpg', 'X_0001.jpg', 'X_0002.jpg']);
  assert.ok(!JSON.stringify(DL().results()).includes('fid-'));
});

test('site wait defaults cover the slow periods observed', async () => {
  page(1);
  DL().start({ level: 13, end: -1 });
  await finish();
  assert.equal(S().cfg.navTimeoutMs, 300000);      // file switch up to about 190 s observed
  assert.equal(S().cfg.singleTimeoutMs, 300000);   // render up to about 167 s observed
  assert.equal(S().cfg.tileTimeoutMs, 120000);
});

test('a slow file switch is waited once more instead of failing', async () => {
  const st = page(3);
  st.switchDelay = 45;   // slower than one wait (30 ms), faster than two
  DL().start({ level: 13, start: 0, end: 0, ...FAST, navTimeoutMs: 30 });
  await finish();
  const s = DL().status();
  assert.equal(s.status, 'done');
  assert.equal(s.done, 1);
  assert.ok(s.slowWaits >= 1);
  assert.ok(S().log.some((l) => /slow site, retrying/.test(l)));
});

test('a switch that never happens fails that file only, the run goes on', async () => {
  const st = page(3);
  st.frozen = true;
  DL().start({ level: 13, start: 0, end: 1, ...FAST, navTimeoutMs: 10 });
  await finish();
  assert.equal(DL().status().status, 'done');
  assert.deepEqual(DL().errors().map((e) => e.index), [0, 1]);
  assert.match(DL().errors()[0].error, /slow site, waited twice/);
});

test('a success after resume removes the stale error of that file', async () => {
  page(3);
  S().done = [{ index: 0, name: 'X_0000.jpg' }];
  S().errors = [{ index: 1, error: 'navigation timeout' }, { index: 7, error: 'kept' }];
  DL().start({ level: 13, start: 1, resume: true, runStart: 0, ...FAST });
  await finish();
  assert.deepEqual(DL().errors(), [{ index: 7, error: 'kept' }]);
  assert.equal(DL().status().done, 3);
});

test('status().total counts the whole run range after a resume', async () => {
  page(5);
  DL().start({ level: 13, start: 0, end: 1, ...FAST });
  await finish();
  assert.equal(DL().status().total, 2);
  // resumed in the same page: the run's first file is kept
  DL().start({ level: 13, start: 2, resume: true, ...FAST });
  await finish();
  assert.equal(DL().status().total, 5);
  assert.equal(DL().status().done, 5);
  // resumed after a reload: runStart comes from the saved settings
  page(5);
  S().done = [{ index: 1 }, { index: 2 }];
  DL().start({ level: 13, start: 3, resume: true, runStart: 1, ...FAST });
  await finish();
  assert.equal(DL().status().total, 4);
  assert.equal(DL().status().done, 4);
});

test('stopAfterSave lets the file in progress finish, then stops', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const st = page(4, async (q, s, dflt) => { if (q.level === '13') await gate; return dflt(q); });
  assert.equal(DL().stopAfterSave(), 'not running');
  DL().start({ level: 13, ...FAST });
  for (let i = 0; i < 500 && !(S().page && S().page.tilesTotal); i++) await new Promise((r) => setTimeout(r, 2));
  assert.equal(DL().status().current, 0);
  assert.match(DL().stopAfterSave(), /after the file in progress/);
  assert.equal(DL().status().stopAfterSave, true);
  release();
  await finish();
  const s = DL().status();
  assert.equal(s.status, 'stopped');
  assert.equal(s.done, 1);
  assert.equal(s.errors, 0);
  assert.deepEqual(st.downloads, ['X_0000.jpg']);
  assert.ok(!S().log.some((l) => /stopped/.test(l)));
});

test('an HTML page instead of an image is a hard stop at once', async () => {
  const st = page(3, () => response(new TextEncoder().encode('<!DOCTYPE html><html><body><form>sign in</form></body></html>'),
    'text/html; charset=utf-8'));
  DL().start({ level: 13, ...FAST });
  await finish();
  const s = DL().status();
  assert.equal(s.status, 'hard-stop');
  assert.equal(s.hardStop, 'non-image responses');
  assert.deepEqual(s.nonImage, { kind: 'html', contentType: 'text/html', bytes: 61, http: 200 });
  assert.equal(st.requests, 1);
  assert.equal(st.downloads.length, 0);
});

test('two files in a row failing with non-image data are a hard stop', async () => {
  const st = page(5, () => response(new TextEncoder().encode('error getting data'), 'text/plain'));
  DL().start({ level: 13, ...FAST });
  await finish();
  const s = DL().status();
  assert.equal(s.status, 'hard-stop');
  assert.equal(s.hardStop, 'non-image responses');
  assert.deepEqual(DL().errors().map((e) => e.index), [0, 1]);
  assert.equal(st.downloads.length, 0);
});

test('a saved file between non-image failures resets the count', async () => {
  const bad = new Set([0, 2]);
  page(3, (q, st, dflt) => (bad.has(st.sel) ? response(new TextEncoder().encode('error'), 'text/plain') : dflt(q)));
  DL().start({ level: 13, ...FAST });
  await finish();
  assert.equal(DL().status().status, 'done');
  assert.deepEqual(DL().errors().map((e) => e.index), [0, 2]);
});

test('HTTP 403 stays a hard stop', async () => {
  page(2, () => response(new Uint8Array(0), 'text/plain', 403));
  DL().start({ level: 13, ...FAST });
  await finish();
  assert.equal(DL().status().hardStop, 'HTTP 403');
});

// ---------------------------------------------------------------- level probe
const DELTA = { 12: 5, 13: 2, 14: 0 };   // round-trip difference per level: 14 is an upscale

class FakeCanvas {
  constructor(w, h) { this.width = w; this.height = h; this.origin = null; }
  getContext() {
    const c = this;
    return {
      drawImage(img) { c.origin = img; },
      getImageData(x, y, w, h) {
        let o = c.origin; let hops = 0;
        while (o instanceof FakeCanvas) { o = o.origin; hops++; }
        return { data: new Uint8ClampedArray(w * h * 4).fill(100 + (hops >= 1 ? DELTA[o.level] : 0)) };
      },
    };
  }
}

function probePage() {
  const st = page(3, (q, s, dflt) => (q.tileSize === '800' && q.id === 'fid-' + s.sel
    ? response(fakeJpeg(800, 700 + Number(q.level)), 'image/jpeg') : dflt(q)));
  globalThis.OffscreenCanvas = FakeCanvas;
  globalThis.createImageBitmap = async (blob) => {
    const size = globalThis.ElarCore.jpegSize(new Uint8Array(await blob.arrayBuffer()));
    return { width: size.width, height: size.height, level: size.height - 700, close() {} };
  };
  return st;
}

test('probeLevels scores each level and suggests the native one, without ids', async () => {
  probePage();
  assert.equal(DL().probeResult(), null);
  assert.equal(DL().probeLevels({ levels: [14, 12, 13] }), 'probing');
  assert.equal(DL().probeLevels({ levels: [13] }), 'already probing');
  assert.equal(DL().start({ level: 13 }), 'level probe running');
  await S().probePromise;
  const r = DL().probeResult();
  assert.equal(r.status, 'done');
  assert.deepEqual(r.levels, [{ level: 12, score: 5, w: 800, h: 712 }, { level: 13, score: 2, w: 800, h: 713 },
    { level: 14, score: 0, w: 800, h: 714 }]);
  assert.equal(r.suggestedNative, 13);
  assert.equal(r.ambiguous, false);
  assert.ok(!JSON.stringify(r).includes('fid-'));
});

test('probeLevels with an index moves the viewer first; it refuses while a run is going', async () => {
  const st = probePage();
  DL().probeLevels({ levels: [13, 14], index: 2, ...FAST });
  S().cfg = Object.assign(S().cfg || {}, FAST);
  await S().probePromise;
  assert.equal(st.sel, 2);
  assert.equal(DL().probeResult().suggestedNative, 13);

  let release;
  const gate = new Promise((r) => { release = r; });
  page(2, async (q, s, dflt) => { await gate; return dflt(q); });
  DL().start({ level: 13, ...FAST });
  assert.match(DL().probeLevels({ levels: [13] }), /^refused/);
  DL().stop();
  release();
  await finish();
});

test('probeLevels needs levels', async () => {
  probePage();
  DL().probeLevels({});
  await S().probePromise;
  assert.equal(DL().probeResult().status, 'error');
  assert.match(DL().probeResult().error, /levels required/);
});
