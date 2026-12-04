// Tests for elar_cycle.js and the resume path of elar_inpage.js with a fake page
// (fake sessionStorage, DOM, viewer combo box and ElarDL; synthetic names only).
// Run: node skills/elar-archive/tests/test_cycle.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const CYCLE = readFileSync(join(HERE, '..', 'scripts', 'elar_cycle.js'), 'utf8');
const INPAGE = readFileSync(join(HERE, '..', 'scripts', 'elar_inpage.js'), 'utf8');
const STEM = 'Ф1Оп2Д3_';   // Cyrillic on purpose: mimics the site's file names (F1 Inv2 Case3)

class FakeStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

/**
 * A fake ELAR page: `names` are the viewer's item texts in viewer order; the
 * file list shows `perPage` rows per page; `selected` is the viewer's index.
 */
function page({ names, perPage = 150, selected = 0, viewerOpen = true }) {
  const st = { page: 1, clicked: [], replaced: null, names, selected, viewerDelay: 1 };
  const pages = Math.ceil(names.length / perPage);
  const comboEl = { id: 'x_storageViewerControl_FilesDropDownList', offsetParent: viewerOpen ? {} : null };
  const pager = { get value() { return String(st.page); } };
  const btn = (delta) => ({
    click() {
      const next = st.page + delta;
      if (next >= 1 && next <= pages) setTimeout(() => { st.page = next; }, 1);
    },
  });
  globalThis.document = {
    querySelector(sel) {
      if (sel.includes('FilesDropDownList')) return comboEl;
      if (sel.includes('tbCurrentPage')) return pages > 1 ? pager : null;
      if (sel.includes('bForward')) return btn(1);
      if (sel.includes('bBack')) return btn(-1);
      return null;
    },
    querySelectorAll() {
      const from = (st.page - 1) * perPage;
      return names.slice(from, from + perPage).map((n, k) => {
        const file = n.split('\\').pop();
        // row text as on the site: number, file name, size in MB (Russian unit)
        return { closest: () => ({ textContent: '12 ' + file + ' 3,1 МБ' }),
          click() {
            st.clicked.push(file);
            if (st.viewerDelay !== null) setTimeout(() => { st.selected = from + k; }, st.viewerDelay || 1);
          } };
      });
    },
  };
  const combo = {
    GetItemCount: () => names.length,
    GetSelectedIndex: () => st.selected,
    GetItem: (i) => ({ text: names[i] }),
  };
  globalThis.ASPxClientControl = { GetControlCollection: () => ({ Get: () => combo }) };
  globalThis.location = { href: 'https://archive.example.invalid/Pages/StorageFiles/StorageFilesList.aspx?x=1#v',
    replace(u) { st.replaced = u; } };
  return st;
}

function fakeDL(D) {
  const calls = [];
  globalThis.__elarDL = D;
  globalThis.ElarDL = {
    stop() { D.stop = true; return 'stopping'; },
    stopAfterSave() { D.stopAfterSaveCalls = (D.stopAfterSaveCalls || 0) + 1; return 'stopping after the file in progress'; },
    status() { return { status: D.status || 'stopped' }; },
    start(o) { calls.push(o); return 'started'; },
  };
  return calls;
}

function load() {
  new Function(CYCLE)();
  const C = globalThis.__elarCycle;
  C.timing.pollMs = 1; C.timing.pageSettleMs = 1; C.timing.pageWaitPolls = 20; C.timing.viewerWaitMs = 30;
  return C;
}

function fresh() {
  globalThis.sessionStorage = new FakeStorage();
  delete globalThis.ElarDL; delete globalThis.__elarDL; delete globalThis.__elarCycle;
  return globalThis.sessionStorage;
}

// Viewer item texts as on the site: Russian 'Fond 1\\Inventory 2\\Case 3\\<file>'.
const names = (n, first = 0) => Array.from({ length: n }, (_, i) => 'Фонд 1\\Опись 2\\Дело 3\\' + STEM + String(i + first).padStart(4, '0') + '.jpg');
const until = async (f) => { for (let i = 0; i < 2000 && !f(); i++) await new Promise((r) => setTimeout(r, 2)); };

test('site waits default to 240 s (slow periods observed up to about 190 s)', () => {
  fresh(); page({ names: names(1) });
  new Function(CYCLE)();
  const t = globalThis.__elarCycle.timing;
  assert.equal(t.pageWaitPolls * t.pollMs, 240000);
  assert.equal(t.viewerWaitMs, 240000);
});

test('listPage waits for a slow page switch within pageWaitPolls', async () => {
  fresh(); const st = page({ names: names(300), perPage: 150 });
  const C = load();
  C.timing.pageWaitPolls = 50;
  // the pager's forward button changes the page only after 30 polls
  const fwd = globalThis.document.querySelector;
  globalThis.document.querySelector = (sel) => (sel.includes('bForward')
    ? { click() { setTimeout(() => { st.page = 2; }, 30); } } : fwd(sel));
  assert.equal(await C.listPage(2), 'page 2');
  assert.equal(C.slowWaits, 0);
  // slower than one wait: reported as slow and waited once more, without a second click
  C.timing.pageWaitPolls = 10;
  let clicks = 0;
  globalThis.document.querySelector = (sel) => (sel.includes('bBack')
    ? { click() { clicks++; setTimeout(() => { st.page = 1; }, 15); } } : fwd(sel));
  assert.equal(await C.listPage(1), 'page 1');
  assert.equal(C.slowWaits, 1);
  assert.equal(clicks, 1);
  C.timing.pageWaitPolls = 2;
  st.page = 2;
  globalThis.document.querySelector = (sel) => (sel.includes('bBack')
    ? { click() { setTimeout(() => { st.page = 1; }, 60); } } : fwd(sel));
  assert.equal(await C.listPage(1), 'page not reached');
});

test('baseName and rowMatches', () => {
  fresh(); page({ names: names(3) });
  const C = load();
  assert.equal(C._baseName('A\\B\\X_0007.jpg'), 'X_0007');
  assert.equal(C._baseName('a/b/scan.tif'), 'scan');
  assert.equal(C._rowMatches('1 X_0007.jpg 2 MB', 'X_0007'), true);
  assert.equal(C._rowMatches('1 X_00070.jpg 2 MB', 'X_0007'), false);
  assert.equal(C._rowMatches('X_00070.jpg X_0007.jpg', 'X_0007'), true);
  assert.equal(C._rowMatches('anything', ''), false);
});

test('prepare saves the run settings, results, errors and the file to reopen', async () => {
  const SS = fresh(); const st = page({ names: names(10), selected: 4 });
  fakeDL({ cfg: { level: 12, mode: 'single', start: 2, end: 8, prefix: 'p_', pad: 3, download: false, concurrency: 2, resume: false },
    done: [{ index: 2, name: 'a.jpg', width: 5, height: 8, seconds: 9, bytes: 10 },
      { index: 4, name: 'b.jpg', width: 5, height: 8, retriedNavigation: true }],
    errors: [{ index: 3, error: 'tile failed: HTTP 500' }, { index: 2, error: 'old' }],
    seenIds: new Map([['id-a', 2]]), log: ['x'] });
  const C = load();
  assert.match(C.prepare(), /^preparing/);
  assert.equal(await C.preparePromise, 'reloading after 4');
  assert.equal(C.prepareResult, 'reloading after 4');
  assert.equal(SS.getItem('elarLast'), '4');
  const cfg = JSON.parse(SS.getItem('elarCfg'));
  assert.deepEqual(cfg, { level: 12, mode: 'single', end: 8, prefix: 'p_', pad: 3, download: false, concurrency: 2 });
  assert.deepEqual(JSON.parse(SS.getItem('elarDone')), [{ index: 2, name: 'a.jpg', width: 5, height: 8 },
    { index: 4, name: 'b.jpg', width: 5, height: 8, retriedNavigation: true }]);
  assert.deepEqual(JSON.parse(SS.getItem('elarErrors')), [{ index: 3, error: 'tile failed: HTTP 500' }]);
  assert.deepEqual(JSON.parse(SS.getItem('elarOpen')), { index: 4, name: STEM + '0004' });
  assert.equal(st.replaced, 'https://archive.example.invalid/Pages/StorageFiles/StorageFilesList.aspx?x=1');
});

test('prepare before the first saved file keeps the first file of the run', async () => {
  let SS = fresh(); page({ names: names(5) });
  fakeDL({ cfg: { level: 13, start: 0 }, done: [] });
  let C = load();
  C.prepare();
  assert.equal(await C.preparePromise, 'reloading after -1');
  assert.equal(SS.getItem('elarLast'), '-1');
  assert.deepEqual(JSON.parse(SS.getItem('elarOpen')), { index: 0, name: STEM + '0000' });
  const calls = fakeDL({});
  await load().resume();
  assert.equal(calls[0].start, 0);

  SS = fresh(); page({ names: names(9) });
  fakeDL({ cfg: { level: 13, start: 5 }, done: [] });
  C = load();
  C.prepare();
  await C.preparePromise;
  assert.equal(SS.getItem('elarLast'), '4');
});

test('resume restores the settings, results and errors', async () => {
  const SS = fresh(); page({ names: names(10) });
  SS.setItem('elarLast', '6');
  SS.setItem('elarCfg', JSON.stringify({ level: 12, mode: 'tiles', end: 8, prefix: 'p_', pad: 3, download: false }));
  SS.setItem('elarDone', JSON.stringify([{ index: 6, name: 'p_006.jpg', width: 5, height: 8 }]));
  SS.setItem('elarErrors', JSON.stringify([{ index: 5, error: 'navigation timeout' }]));
  SS.setItem('elarSeen', JSON.stringify([['id-6', 6]]));
  const D = {};
  const calls = fakeDL(D);
  const C = load();
  assert.equal(await C.resume(), 'started');
  assert.deepEqual(calls[0], { level: 12, mode: 'tiles', end: 8, prefix: 'p_', pad: 3, download: false, start: 7, resume: true });
  assert.equal(D.done.length, 1);
  assert.deepEqual(D.errors, [{ index: 5, error: 'navigation timeout' }]);
  assert.equal(D.seenIds.get('id-6'), 6);
  assert.match(D.log[D.log.length - 1], /resumed after reload at 7/);
});

test('resume without prepare refuses instead of starting at file 1', async () => {
  fresh(); page({ names: names(3) });
  const calls = fakeDL({});
  await assert.rejects(load().resume(), /prepare/);
  assert.equal(calls.length, 0);
});

test('reopen walks the list pages and finds the row by the saved name', async () => {
  // File numbers start at 1 here: viewer index 160 is named ..._0161.
  const SS = fresh(); const st = page({ names: names(201, 1), perPage: 150 });
  SS.setItem('elarOpen', JSON.stringify({ index: 160, name: STEM + '0161' }));
  const C = load();
  assert.match(C.reopen(), /searching/);
  await C.reopenPromise;
  assert.equal(C.openResult, 'viewer open');
  assert.equal(st.page, 2);
  assert.equal(st.selected, 160);
  assert.deepEqual(st.clicked, [STEM + '0161.jpg']);
});

test('openAt falls back to the zero-padded index only without a saved name', async () => {
  fresh(); const st = page({ names: names(3) });
  const C = load();
  assert.equal(await C.openAt(2), 'clicked');
  assert.deepEqual(st.clicked, [STEM + '0002.jpg']);
});

test('reopen stops with a reason after the last list page', async () => {
  const SS = fresh(); page({ names: names(160), perPage: 150 });
  SS.setItem('elarOpen', JSON.stringify({ index: 5, name: 'NOT_THERE_0005' }));
  const C = load();
  C.reopen();
  await C.reopenPromise;
  assert.equal(C.openResult, 'row not found on pages 1-2 (last page)');
});

test('openAtAnyPage starting on page 2 first reaches page 1, or fails clearly', async () => {
  // slow but successful switch back to page 1 (slower than one wait, faster than two)
  let SS = fresh(); let st = page({ names: names(300), perPage: 150 });
  st.page = 2;
  let C = load();
  C.timing.pageWaitPolls = 10;
  const q = globalThis.document.querySelector;
  globalThis.document.querySelector = (sel) => (sel.includes('bBack')
    ? { click() { setTimeout(() => { st.page = 1; }, 15); } } : q(sel));
  assert.equal(await C.openAtAnyPage(3, { name: STEM + '0003' }), 'clicked');
  assert.deepEqual(st.clicked, [STEM + '0003.jpg']);

  // page 1 never reached: no search on the wrong page
  SS = fresh(); st = page({ names: names(300), perPage: 150 });
  st.page = 2;
  C = load();
  C.timing.pageWaitPolls = 2;
  const q2 = globalThis.document.querySelector;
  globalThis.document.querySelector = (sel) => (sel.includes('bBack') ? { click() {} } : q2(sel));
  assert.equal(await C.openAtAnyPage(200, { name: STEM + '0200' }), 'error: list page 1 not reached (page not reached)');
  assert.equal(C.openResult, 'error: list page 1 not reached (page not reached)');
  assert.deepEqual(st.clicked, []);   // file 200 is on page 2, but nothing was clicked
});

test('reopen waits for a slow viewer once more, then gives a reason', async () => {
  let SS = fresh(); let st = page({ names: names(5) });
  st.viewerDelay = 45;   // slower than one viewer wait (30), faster than two
  SS.setItem('elarOpen', JSON.stringify({ index: 2, name: STEM + '0002' }));
  let C = load();
  C.reopen();
  await until(() => /slow site/.test(String(C.openResult)));
  assert.equal(C.openResult, 'waiting for the viewer: slow site, retrying');
  await C.reopenPromise;
  assert.equal(C.openResult, 'viewer open');
  assert.equal(C.slowWaits, 1);

  SS = fresh(); st = page({ names: names(5) });
  st.viewerDelay = null;   // the viewer never shows the file
  SS.setItem('elarOpen', JSON.stringify({ index: 2, name: STEM + '0002' }));
  C = load();
  C.reopen();
  await C.reopenPromise;
  assert.equal(C.openResult, 'viewer did not appear (slow site, waited twice)');
});

test('prepare lets the file in progress finish (stopAfterSave) and returns at once', async () => {
  const SS = fresh(); const st = page({ names: names(10), selected: 3 });
  const D = { cfg: { level: 13, start: 0, runStart: 0 }, done: [{ index: 2, name: 'a.jpg', width: 1, height: 1 }], status: 'running' };
  fakeDL(D);
  const C = load();
  assert.match(C.prepare(), /^preparing/);
  assert.equal(C.prepare(), 'already preparing');
  assert.equal(C.prepareResult, 'waiting for the file in progress');
  assert.equal(D.stopAfterSaveCalls, 1);
  assert.equal(D.stop, undefined);          // never the abandoning stop()
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(st.replaced, null);          // still waiting: the file is in progress
  D.done.push({ index: 3, name: 'b.jpg', width: 1, height: 1 });
  D.status = 'stopped';
  assert.equal(await C.preparePromise, 'reloading after 3');
  assert.equal(JSON.parse(SS.getItem('elarCfg')).runStart, 0);
  assert.ok(st.replaced);
});

test('prepare without the loader reports a reason instead of throwing', () => {
  fresh(); page({ names: names(2) });
  assert.match(load().prepare(), /^error: ElarDL not loaded/);
});

test('viewerAt confirms the file by its number when no name is known', async () => {
  const SS = fresh(); const st = page({ names: names(5, 1), selected: 3 });   // numbers start at 1
  const C = load();
  assert.equal(C.viewerAt(3), false);              // item 3 is ..._0004, not 0003
  assert.equal(C.viewerAt(3, { first: 1 }), true);
  assert.equal(C.viewerAt(3, { first: 2 }), false);
  // openAt with first remembers it for viewerAt
  assert.equal(await C.openAt(3, null, { first: 1 }), 'clicked');
  assert.deepEqual(st.clicked, [STEM + '0004.jpg']);
  assert.equal(C.viewerAt(3), true);
  // a direct openAtAnyPage(idx) without a name: the number decides
  SS.setItem('elarOpen', JSON.stringify({ index: 1, name: STEM + '0002' }));
  st.selected = 2;
  assert.equal(C.viewerAt(2, { first: 0 }), false);
  assert.equal(C.viewerAt(2, { name: STEM + '0003' }), true);
});

test('viewerAt checks the index and the saved name', () => {
  const SS = fresh(); const st = page({ names: names(5), selected: 3 });
  const C = load();
  SS.setItem('elarOpen', JSON.stringify({ index: 3, name: STEM + '0003' }));
  assert.equal(C.viewerAt(), true);
  SS.setItem('elarOpen', JSON.stringify({ index: 3, name: 'other' }));
  assert.equal(C.viewerAt(), false);
  st.selected = 2;
  assert.equal(C.viewerAt(3), false);
});

test('cleanup removes every key, including the run state', () => {
  const SS = fresh(); page({ names: names(1) });
  const C = load();
  for (const k of C.KEYS) SS.setItem(k, '1');
  SS.setItem('unrelated', 'keep');
  assert.equal(C.cleanup(), 'cleaned');
  for (const k of ['elarCode', 'elarCycleCode', 'elarSeen', 'elarLast', 'elarLog', 'elarCfg', 'elarDone', 'elarErrors', 'elarOpen']) {
    assert.equal(SS.getItem(k), null, k);
  }
  assert.equal(SS.getItem('unrelated'), 'keep');
});

test('ElarDL.start keeps errors on resume and clears a previous fatal error', async () => {
  fresh(); delete globalThis.ASPxClientControl;
  globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
  new Function(INPAGE)();
  const S = globalThis.__elarDL;
  S.errors = [{ index: 1, error: 'x' }];
  S.done = [{ index: 0 }];
  S.fatal = 'old failure';
  assert.equal(globalThis.ElarDL.start({ start: 2, resume: true }), 'started');
  assert.equal(S.fatal, null);
  assert.deepEqual(globalThis.ElarDL.errors(), [{ index: 1, error: 'x' }]);
  assert.equal(globalThis.ElarDL.results().length, 1);
  await S.promise;   // no viewer in the fake page: the run ends with an error
  assert.equal(globalThis.ElarDL.status().status, 'error');
  globalThis.ElarDL.start({ start: 0 });
  assert.equal(S.fatal, null);
  assert.deepEqual(globalThis.ElarDL.errors(), []);
  await S.promise;
});
