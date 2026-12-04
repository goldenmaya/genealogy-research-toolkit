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
function page({ names, perPage = 150, selected = 0, viewerOpen = true, pagerAlways = false }) {
  const st = { page: 1, clicked: [], replaced: null, names, selected, viewerDelay: 1, scrolled: [], pageClicks: [], links: new Map() };
  const pages = Math.ceil(names.length / perPage);
  const comboEl = { id: 'x_storageViewerControl_FilesDropDownList', offsetParent: viewerOpen ? {} : null };
  st.comboEl = comboEl;
  const pager = { get value() { return String(st.page); } };
  const btn = (delta) => ({
    click() {
      st.pageClicks.push(delta);
      const next = st.page + delta;
      if (next >= 1 && next <= pages) setTimeout(() => { st.page = next; }, 1);
    },
  });
  globalThis.document = {
    querySelector(sel) {
      if (sel.includes('FilesDropDownList')) return comboEl;
      if (sel.includes('tbCurrentPage')) return pages > 1 || pagerAlways ? pager : null;
      if (sel.includes('bForward')) return btn(1);
      if (sel.includes('bBack')) return btn(-1);
      return null;
    },
    querySelectorAll(sel) {
      if (String(sel).includes('data-elar-target')) return Array.from(st.links.values()).filter((l) => l.attrs['data-elar-target']);
      const from = (st.page - 1) * perPage;
      return names.slice(from, from + perPage).map((n, k) => {
        const key = st.page + ':' + k;
        if (st.links.has(key)) return st.links.get(key);
        const file = n.split('\\').pop();
        // row text as on the site: number, file name, size in MB (Russian unit)
        const link = { file, attrs: {}, closest: () => ({ textContent: '12 ' + file + ' 3,1 МБ' }),
          setAttribute(a, v) { this.attrs[a] = v; },
          removeAttribute(a) { delete this.attrs[a]; },
          scrollIntoView() { st.scrolled.push(file); },
          click() {
            st.clicked.push(file);
            if (st.viewerDelay !== null) setTimeout(() => { st.selected = from + k; }, st.viewerDelay || 1);
          } };
        st.links.set(key, link);
        return link;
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
  delete globalThis.__elarCycle;
  new Function(CYCLE)();
  const C = globalThis.__elarCycle;
  C.timing.pollMs = 1; C.timing.pageSettleMs = 1; C.timing.pageWaitPolls = 20; C.timing.viewerWaitMs = 30;
  return C;
}

function fresh() {
  globalThis.sessionStorage = new FakeStorage();
  delete globalThis.ElarDL; delete globalThis.__elarDL; delete globalThis.__elarCycle; delete globalThis.__elarOpeningToken;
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

test('reopen (default) pages to the row, scrolls and marks it, and does not click', async () => {
  // File numbers start at 1 here: viewer index 160 is named ..._0161.
  const SS = fresh(); const st = page({ names: names(201, 1), perPage: 150 });
  SS.setItem('elarOpen', JSON.stringify({ index: 160, name: STEM + '0161' }));
  const C = load();
  assert.match(C.reopen(), /searching/);
  await C.reopenPromise;
  assert.equal(C.openResult, 'row ready: click the magnifier of ' + STEM + '0161');
  assert.equal(st.page, 2);
  assert.deepEqual(st.clicked, []);                       // no script click
  assert.deepEqual(st.scrolled, [STEM + '0161.jpg']);
  const marked = globalThis.document.querySelectorAll('[data-elar-target]');
  assert.deepEqual(marked.map((l) => l.file), [STEM + '0161.jpg']);
  assert.ok(SS.getItem('elarOpening'));                   // a click is expected now
  // Claude's real mouse click on that magnifier, then watchViewer()
  marked[0].click();
  assert.match(C.watchViewer(), /waiting for the viewer on file 160/);
  await C.reopenPromise;
  assert.equal(C.openResult, 'viewer open');
  assert.equal(st.selected, 160);
  assert.equal(SS.getItem('elarOpening'), null);
});

test('reopen with scriptClick clicks the row itself and waits for the viewer', async () => {
  const SS = fresh(); const st = page({ names: names(201, 1), perPage: 150 });
  SS.setItem('elarOpen', JSON.stringify({ index: 160, name: STEM + '0161' }));
  const C = load();
  C.reopen({ scriptClick: true });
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
  assert.equal(await C.openAtAnyPage(3, { name: STEM + '0003', scriptClick: true }), 'clicked');
  assert.deepEqual(st.clicked, [STEM + '0003.jpg']);

  // page 1 never reached: no search on the wrong page
  SS = fresh(); st = page({ names: names(300), perPage: 150 });
  st.page = 2;
  C = load();
  C.timing.pageWaitPolls = 2;
  const q2 = globalThis.document.querySelector;
  globalThis.document.querySelector = (sel) => (sel.includes('bBack') ? { click() {} } : q2(sel));
  assert.equal(await C.openAtAnyPage(200, { name: STEM + '0200', scriptClick: true }), 'error: list page 1 not reached (page not reached)');
  assert.equal(C.openResult, 'error: list page 1 not reached (page not reached)');
  assert.deepEqual(st.clicked, []);   // file 200 is on page 2, but nothing was clicked
});

test('reopen waits for a slow viewer once more, then gives a reason', async () => {
  let SS = fresh(); let st = page({ names: names(5) });
  st.viewerDelay = 45;   // slower than one viewer wait (30), faster than two
  SS.setItem('elarOpen', JSON.stringify({ index: 2, name: STEM + '0002' }));
  let C = load();
  C.reopen({ scriptClick: true });
  await until(() => /slow site/.test(String(C.openResult)));
  assert.equal(C.openResult, 'waiting for the viewer: slow site, retrying');
  await C.reopenPromise;
  assert.equal(C.openResult, 'viewer open');
  assert.equal(C.slowWaits, 1);

  SS = fresh(); st = page({ names: names(5) });
  st.viewerDelay = null;   // the viewer never shows the file
  SS.setItem('elarOpen', JSON.stringify({ index: 2, name: STEM + '0002' }));
  C = load();
  C.reopen({ scriptClick: true });
  await C.reopenPromise;
  assert.equal(C.openResult, 'viewer did not appear (slow site, waited twice)');
  assert.equal(SS.getItem('elarOpening'), null);   // no false 'page reloaded on click' after Claude's own reload
  delete globalThis.__elarOpeningToken;
  assert.equal(load().openResult, null);

  // row ready, the real click does not open the viewer: watchViewer gives up and clears the marker too
  SS = fresh(); st = page({ names: names(5) });
  st.viewerDelay = null;
  SS.setItem('elarOpen', JSON.stringify({ index: 2, name: STEM + '0002' }));
  C = load();
  C.reopen();
  await C.reopenPromise;
  assert.match(C.openResult, /^row ready/);
  assert.ok(SS.getItem('elarOpening'));
  C.watchViewer();
  await C.reopenPromise;
  assert.match(C.openResult, /^viewer did not appear/);
  assert.equal(SS.getItem('elarOpening'), null);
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

test('a page reload instead of the viewer after a click is reported on the next evaluation', async () => {
  const SS = fresh(); const st = page({ names: names(5) });
  st.viewerDelay = null;                       // the click does not open the viewer...
  st.comboEl.offsetParent = null;              // ...and no viewer is shown
  let C = load();
  assert.equal(await C.openAt(2), 'clicked');
  assert.ok(SS.getItem('elarOpening'));
  // re-evaluating in the same page is not a reload: no report
  C = load();
  assert.equal(C.openResult, null);
  // the page reloads: window state is gone, sessionStorage stays
  delete globalThis.__elarOpeningToken;
  C = load();
  assert.equal(C.openResult, 'page reloaded on click');
  assert.deepEqual(C.reloadedOnClick, { index: 2 });
  assert.equal(SS.getItem('elarOpening'), null);
  assert.equal(load().openResult, null);       // reported once
});

test('no reload report when the viewer did open, or after the real-click row-ready path', async () => {
  const SS = fresh(); const st = page({ names: names(5) });
  let C = load();
  await C.openAt(1);
  await until(() => st.selected === 1);
  assert.equal(C.viewerAt(1), true);           // viewer open: the marker is cleared
  assert.equal(SS.getItem('elarOpening'), null);
  delete globalThis.__elarOpeningToken;
  assert.equal(load().openResult, null);
  // row ready (no click yet), then the page reloads after Claude's real click
  st.comboEl.offsetParent = null;
  C = load();
  assert.match(await C.openAtAnyPage(3), /^row ready/);
  delete globalThis.__elarOpeningToken;
  assert.equal(load().openResult, 'page reloaded on click');
});

test('waitViewer called directly sets openResult itself', async () => {
  fresh(); const st = page({ names: names(5), selected: 2 });
  const C = load();
  assert.equal(await C.waitViewer(2, { name: STEM + '0002' }), 'viewer open');
  assert.equal(C.openResult, 'viewer open');
  st.selected = 1;
  assert.equal(await C.waitViewer(2, { name: STEM + '0002' }), 'viewer did not appear (slow site, waited twice)');
  assert.equal(C.openResult, 'viewer did not appear (slow site, waited twice)');
});

test('scriptClick on page 1 of a fresh multi-page list pages forward and back first', async () => {
  fresh(); const st = page({ names: names(300), perPage: 150 });
  const C = load();
  assert.equal(await C.openAtAnyPage(3, { name: STEM + '0003', scriptClick: true }), 'clicked');
  assert.deepEqual(st.pageClicks, [1, -1]);
  assert.equal(st.page, 1);
  assert.deepEqual(st.clicked, [STEM + '0003.jpg']);
  // already paged in this page: no second round trip
  st.pageClicks = []; st.clicked = [];
  assert.equal(await C.openAtAnyPage(4, { name: STEM + '0004', scriptClick: true }), 'clicked');
  assert.deepEqual(st.pageClicks, []);
  // a list of one page with a pager: page 2 is not waited for
  fresh(); const st1 = page({ names: names(100), perPage: 150, pagerAlways: true });
  const C1 = load();
  assert.equal(await C1.openAtAnyPage(3, { name: STEM + '0003', scriptClick: true }), 'clicked');
  assert.deepEqual(st1.pageClicks, []);
  assert.deepEqual(st1.clicked, [STEM + '0003.jpg']);
  // turned off
  fresh(); const st2 = page({ names: names(300), perPage: 150 });
  const C2 = load();
  C2.configure({ primeFragment: false });
  assert.equal(await C2.openAtAnyPage(3, { name: STEM + '0003', scriptClick: true }), 'clicked');
  assert.deepEqual(st2.pageClicks, []);
});

test('prepare refuses after a hard stop and keeps it; resume refuses until the owner cleared it', async () => {
  let SS = fresh(); page({ names: names(5), selected: 1 });
  fakeDL({ cfg: { level: 13, start: 0 }, done: [{ index: 0, name: 'a.jpg' }], status: 'hard-stop', hardStop: 'HTTP 429' });
  globalThis.ElarDL.status = () => ({ status: 'hard-stop', hardStop: 'HTTP 429' });
  let C = load();
  assert.equal(C.prepare(), 'error: hard stop (HTTP 429)');
  assert.equal(C.prepareResult, 'error: hard stop (HTTP 429)');

  // a hard stop while prepare waits for the file in progress: no reload, the stop is kept
  SS = fresh(); const st = page({ names: names(5), selected: 1 });
  const D = { cfg: { level: 13, start: 0 }, done: [], status: 'running' };
  fakeDL(D);
  globalThis.ElarDL.status = () => ({ status: D.status, hardStop: D.hardStop || null });
  C = load();
  assert.match(C.prepare(), /^preparing/);
  D.status = 'hard-stop'; D.hardStop = 'non-image responses';
  assert.equal(await C.preparePromise, 'error: hard stop (non-image responses)');
  assert.equal(st.replaced, null);
  assert.equal(SS.getItem('elarHardStop'), 'non-image responses');

  SS.setItem('elarLast', '0');
  const calls = fakeDL({});
  C = load();
  assert.match(await C.resume(), /^refused: hard stop \(non-image responses\)/);
  assert.equal(calls.length, 0);
  assert.equal(await C.resume({ ownerCleared: true }), 'started');
  assert.equal(calls[0].ownerCleared, true);
  assert.equal(calls[0].start, 1);
});

test('configure keeps rowsPerPage, other timing overrides and first across a reload', async () => {
  const SS = fresh(); page({ names: names(10, 1), perPage: 100 });
  let C = load();
  const r = C.configure({ rowsPerPage: 100, first: 1, viewerWaitMs: 50, unknown: 5 });
  assert.equal(r.rowsPerPage, 100);
  assert.equal(r.first, 1);
  assert.equal('unknown' in r, false);
  assert.deepEqual(JSON.parse(SS.getItem('elarCycleCfg')).timing, { pollMs: 1, pageSettleMs: 1, pageWaitPolls: 20, viewerWaitMs: 50, rowsPerPage: 100 });
  // a reload: the cycle code is evaluated again
  delete globalThis.__elarCycle;
  new Function(CYCLE)();
  C = globalThis.__elarCycle;
  assert.equal(C.timing.rowsPerPage, 100);
  assert.equal(C.timing.viewerWaitMs, 50);
  assert.equal(C.first, 1);
});

test('prepare saves timing overrides set directly; reopen without a saved name uses first', async () => {
  const SS = fresh(); const st = page({ names: names(10, 1), selected: 3 });
  fakeDL({ cfg: { level: 13, start: 0 }, done: [{ index: 3, name: 'x.jpg' }] });
  let C = load();
  C.timing.rowsPerPage = 120;
  C.first = 1;
  await (C.prepare(), C.preparePromise);
  assert.equal(JSON.parse(SS.getItem('elarCycleCfg')).timing.rowsPerPage, 120);
  assert.equal(JSON.parse(SS.getItem('elarCycleCfg')).first, 1);
  // no name known for the file to reopen: the number with first decides
  SS.setItem('elarOpen', JSON.stringify({ index: 3, name: null }));
  delete globalThis.__elarCycle;
  new Function(CYCLE)();
  C = globalThis.__elarCycle;
  C.timing.pollMs = 1; C.timing.viewerWaitMs = 30;
  st.selected = 0;
  C.reopen({ scriptClick: true });
  await C.reopenPromise;
  assert.deepEqual(st.clicked, [STEM + '0004.jpg']);
  assert.equal(C.openResult, 'viewer open');
});
