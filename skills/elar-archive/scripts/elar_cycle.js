/*
 * ELAR in-page helper: planned reset of the page between files.
 *
 * Why: after about ten files the site's file switch gets slower and slower
 * (10-25 s fresh, 90-190 s later). Closing and reopening the viewer does not
 * help; a reload of the file list page does. This helper makes the reload
 * cycle cheap: ElarDL.stopAfterSave() (the file in progress is finished, not
 * abandoned) -> remember the run in sessionStorage -> reload the list URL
 * without the fragment -> open the viewer on the last saved file with the
 * list's own "show file" magnifier -> resume with the same settings.
 *
 * Paste elar_inpage.js first, then this file (it defines window.__elarCycle).
 * Keep the loader source under sessionStorage key `elarCode` and this file
 * under `elarCycleCode` so both survive the reload and can be re-evaluated:
 *   sessionStorage.setItem('elarCode', <text of elar_inpage.js>)
 *   sessionStorage.setItem('elarCycleCode', <text of this file>)
 * Keys this helper uses (all removed by cleanup()):
 *   elarCode, elarCycleCode  the two scripts
 *   elarCfg                  the run's settings (level, mode, end, prefix, pad, download, runStart, ...)
 *   elarLast                 index of the last saved file
 *   elarDone, elarErrors     per-file summaries and errors of the whole run
 *   elarSeen, elarLog        seen file ids (kept inside the page) and the last 200 log lines
 *   elarOpen                 { index, name } of the file to reopen: the viewer's own file name
 *   elarCycleCfg             timing overrides (rowsPerPage, ...) and `first`, set with configure()
 *   elarOpening              marker written just before a magnifier click (see below)
 *   elarHardStop             a hard stop of the downloader; resume() refuses while it is set
 *
 * Opening the viewer. On the live site a SCRIPT click (link.click()) on the magnifier of a
 * freshly loaded list whose URL had no '#&&CurrentNode...' fragment reloaded the whole page
 * (twice in a row), wiping the in-page state; a REAL mouse click on the same magnifier opened
 * the viewer, and after a page change of the list (which also sets the fragment) script clicks
 * worked too. Observed, cause not proven. Therefore reopen() and openAtAnyPage() by default
 * only page to the row, scroll its magnifier into view, mark it with data-elar-target="1" and
 * report 'row ready: click the magnifier of <file>'; Claude clicks it with a real mouse click
 * (Claude in Chrome: find / read_page for the element, then the computer tool's left_click) and
 * calls watchViewer(). { scriptClick: true } clicks by script instead. Before any click an
 * 'elarOpening' marker is written; if the page reloads instead of opening the viewer, the next
 * evaluation of this file sets openResult = 'page reloaded on click'.
 * The viewer appeared 18-46 s after the click on the live site (its file box was still empty at
 * 18 s): waitViewer() polls viewerAt(idx) for up to timing.viewerWaitMs (240 s), once more if slow.
 *
 * Cycle (each step is a short JavaScript-tool call; nothing long is awaited):
 *   1. new Function(sessionStorage.getItem('elarCycleCode'))(); __elarCycle.prepare()
 *      // not awaited: waits for the file in progress (its render can take minutes), then reloads;
 *      // refuses with 'error: hard stop (...)' after a hard stop
 *   2. poll: typeof __elarCycle === 'undefined' ? 'reloaded' : __elarCycle.prepareResult
 *      until 'reloaded' (a new page has no __elarCycle); a reason string means it did not reload.
 *      Then wait 5-10 s; the tab must be on the list URL without a fragment. The list may come
 *      back on any page (the site restores it): reopen() handles that.
 *   3. new Function(sessionStorage.getItem('elarCycleCode'))(); wait ~3 s after the page load;
 *      __elarCycle.reopen()     // not awaited: pages to the saved file's row and marks it
 *      poll: typeof __elarCycle === 'undefined' ? 'page reloaded' : __elarCycle.openResult
 *      until 'row ready: click the magnifier of <file>' (or a reason); real mouse click on that
 *      magnifier; __elarCycle.watchViewer(); poll openResult until 'viewer open' (or a reason).
 *      Each site wait is up to 240 s; an expired one shows ': slow site, retrying' and is waited
 *      once more.
 *   4. await __elarCycle.resume()   // refuses while elarHardStop is set; resume({ ownerCleared: true })
 *
 * Nothing here prints ids, URLs or cookies; return values are short strings.
 */
(function (root) {
  'use strict';
  const SS = root.sessionStorage;
  const KEYS = ['elarCode', 'elarCycleCode', 'elarCfg', 'elarLast', 'elarDone', 'elarErrors', 'elarSeen', 'elarLog', 'elarOpen',
    'elarCycleCfg', 'elarOpening', 'elarHardStop'];
  // Run settings carried across a reload; start and resume are set by resume().
  const CFG_KEYS = ['level', 'mode', 'end', 'prefix', 'pad', 'download', 'concurrency', 'quality', 'tileRetries',
    'tileTimeoutMs', 'singleTimeoutMs', 'navTimeoutMs', 'pageAttempts', 'settleMs', 'runStart', 'nonImageFiles',
    'failedFilesStop', 'maxWalk', 'pollMs', 'retryBaseMs', 'failPauseMs', 'seedWaitMs'];
  // Site waits, configurable via __elarCycle.timing. Observed on the live site: a list page
  // switch 20-45 s (15 s was too short), the viewer 18-46 s after the magnifier click on a
  // fresh page; in slow periods a viewer file switch took up to about 190 s. So each wait is
  // up to 240 s, and an expired wait is reported as 'slow site, retrying' and waited once more.
  // A list page with fewer than rowsPerPage magnifier rows is taken as the last page (150 on the
  // first site tested; Step 4 counts page 1 and sets it with configure()). primeFragment: before a
  // script click on page 1 of a fresh list, page forward and back once (see openAtAnyPage).
  const TIMING_DEFAULTS = { pollMs: 1000, pageWaitPolls: 240, pageSettleMs: 4000, viewerWaitMs: 240000, rowsPerPage: 150,
    primeFragment: true };
  const timing = Object.assign({}, TIMING_DEFAULTS);
  const OPENING_MAX_AGE_MS = 10 * 60 * 1000;   // an older 'elarOpening' marker is ignored
  const SHOW_FILE = 'a[title="Показать файл"]';   // the live site's literal title: Russian for "Show file"
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $id = (suffix) => document.querySelector('[id$="_storageViewerControl_' + suffix + '"]');

  function combo() {
    const el = $id('FilesDropDownList');
    if (!el || typeof root.ASPxClientControl === 'undefined') return null;
    return root.ASPxClientControl.GetControlCollection().Get(el.id) || null;
  }

  /** Viewer item text -> file name without folders and extension ('A\B\X_0007.jpg' -> 'X_0007'). */
  function baseName(text) {
    const b = String(text || '').split(/[\\/]/).pop().trim();
    return b.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  }

  /** True when `name` occurs in the row text and is not followed by another digit. */
  function rowMatches(rowText, name) {
    if (!name) return false;
    const t = String(rowText || '');
    for (let i = t.indexOf(name); i !== -1; i = t.indexOf(name, i + 1)) {
      if (!/[0-9]/.test(t.charAt(i + name.length))) return true;
    }
    return false;
  }

  function readJson(key, dflt) {
    try {
      const v = JSON.parse(SS.getItem(key));
      return v == null ? dflt : v;
    } catch (e) {
      return dflt;
    }
  }

  /** Zero-padded file number of viewer index idx: the first file's number is `first` (default 0). */
  function fileNumber(idx, first) {
    return String(idx + (first || 0)).padStart(4, '0');
  }

  /**
   * Magnifier link of the row for file idx. The row is found by the viewer's own
   * file name saved before the reload; only when no name is known, by '_' + the
   * zero-padded number idx + first (pass `first` when the first file's number is not 0).
   */
  function rowLink(idx, name, first) {
    const want = name ? baseName(name) : '_' + fileNumber(idx, first);
    return Array.from(document.querySelectorAll(SHOW_FILE)).find((a) => {
      const tr = a.closest('tr');
      return tr && rowMatches(tr.textContent, want);
    });
  }

  function pagerInput() { return document.querySelector('[id$="_pagingControl__tbCurrentPage"]'); }
  function currentPage() {
    const cur = pagerInput();
    if (!cur) return null;
    const n = Number(cur.value || cur.textContent);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function summary(d) {
    const s = { index: d.index, name: d.name, width: d.width, height: d.height };
    if (d.retriedNavigation) s.retriedNavigation = true;
    return s;
  }

  /** Viewer open: the file box exists, is shown and has items (any file selected). */
  function viewerShown() {
    const el = $id('FilesDropDownList');
    const c = combo();
    return !!(el && el.offsetParent && c && c.GetItemCount() > 0);
  }

  /**
   * Before a click on a magnifier (by script, or by Claude's real mouse click
   * after 'row ready'): remember it in sessionStorage with a token that lives
   * only in this page. If the page reloads instead of opening the viewer, the
   * next evaluation of this file finds the marker without the token.
   */
  function markOpening(idx) {
    const token = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8);
    root.__elarOpeningToken = token;
    SS.setItem('elarOpening', JSON.stringify({ index: idx, at: Date.now(), token }));
  }

  function clearOpening() { SS.removeItem('elarOpening'); }

  /** Timing values that differ from the defaults, and `first`, kept across reloads. */
  function saveCycleCfg() {
    const t = {};
    Object.keys(TIMING_DEFAULTS).forEach((k) => { if (timing[k] !== TIMING_DEFAULTS[k]) t[k] = timing[k]; });
    const c = { timing: t };
    if (Cycle.first != null) c.first = Cycle.first;
    SS.setItem('elarCycleCfg', JSON.stringify(c));
  }

  const Cycle = {
    KEYS,
    timing,
    first: null,
    openResult: null,
    lastOpened: null,
    slowWaits: 0,
    reopenPromise: null,
    _baseName: baseName,
    _rowMatches: rowMatches,

    prepareResult: null,
    preparePromise: null,

    /**
     * Set timing values (rowsPerPage, pollMs, ...) and `first` (the number of the
     * first file when it is not 0) and keep them in sessionStorage, so that they
     * survive the reload cycle. Returns the current settings.
     */
    configure(o) {
      const opts = o || {};
      Object.keys(opts).forEach((k) => {
        if (k === 'first') Cycle.first = opts.first == null ? null : Number(opts.first);
        else if (k in TIMING_DEFAULTS) timing[k] = opts[k];
      });
      saveCycleCfg();
      return Object.assign({ first: Cycle.first }, timing);
    },

    /**
     * Let the file in progress finish (ElarDL.stopAfterSave), save the run and
     * reload the list page (no fragment). Returns at once: the file in progress
     * can take minutes, longer than one JavaScript-tool call. Poll
     * Cycle.prepareResult ('waiting for the file in progress', 'reloading after N'
     * or 'error: ...'); after the reload the new page has no __elarCycle at all.
     */
    prepare() {
      if (!root.ElarDL || !root.__elarDL) return 'error: ElarDL not loaded';
      if (Cycle.prepareResult === 'waiting for the file in progress') return 'already preparing';
      const st0 = root.ElarDL.status();
      if (st0.status === 'hard-stop' || st0.hardStop || SS.getItem('elarHardStop')) {
        Cycle.prepareResult = 'error: hard stop (' + (st0.hardStop || SS.getItem('elarHardStop')) + ')';
        return Cycle.prepareResult;
      }
      Cycle.prepareResult = 'waiting for the file in progress';
      Cycle.preparePromise = Cycle._prepare().then(
        (r) => { Cycle.prepareResult = r; return r; },
        (e) => { Cycle.prepareResult = 'error: ' + String((e && e.message) || e); return Cycle.prepareResult; },
      );
      return 'preparing: waiting for the file in progress, then reloading';
    },

    async _prepare() {
      const D = root.__elarDL;
      if (root.ElarDL.status().status === 'running') root.ElarDL.stopAfterSave();
      while (root.ElarDL.status().status === 'running') await sleep(timing.pollMs);
      const st = root.ElarDL.status();
      if (st.status === 'hard-stop' || st.hardStop) {
        SS.setItem('elarHardStop', String(st.hardStop || 'hard stop'));
        return 'error: hard stop (' + (st.hardStop || 'hard stop') + ')';
      }
      const done = D.done || [];
      const saved = SS.getItem('elarLast');
      let last;
      if (done.length) last = done[done.length - 1].index;
      else if (saved !== null) last = Number(saved);
      else last = (D.cfg && D.cfg.start != null ? D.cfg.start : 0) - 1;   // nothing saved yet
      SS.setItem('elarLast', String(last));
      if (D.cfg) {
        const c = {};
        CFG_KEYS.forEach((k) => { if (k in D.cfg) c[k] = D.cfg[k]; });
        SS.setItem('elarCfg', JSON.stringify(c));
      }
      const doneIdx = new Set(done.map((d) => d.index));
      SS.setItem('elarDone', JSON.stringify(done.map(summary)));
      SS.setItem('elarErrors', JSON.stringify((D.errors || []).filter((e) => !doneIdx.has(e.index))));
      SS.setItem('elarSeen', JSON.stringify(Array.from((D.seenIds || new Map()).entries())));
      SS.setItem('elarLog', JSON.stringify((D.log || []).slice(-200)));
      // The file to reopen: the last saved one, or the first one of the run.
      const openIdx = Math.max(last, 0);
      let name = null;
      const c = combo();
      if (c && openIdx < c.GetItemCount()) {
        const it = c.GetItem(openIdx);
        name = it && it.text ? baseName(it.text) : null;
      }
      const prev = readJson('elarOpen', null);
      if (!name && prev && prev.index === openIdx) name = prev.name || null;
      SS.setItem('elarOpen', JSON.stringify({ index: openIdx, name }));
      saveCycleCfg();
      clearOpening();
      location.replace(location.href.split('#')[0]);
      return 'reloading after ' + last;
    },

    /**
     * Switch the list to page n (1-based) with the pager's own buttons. The list
     * is refreshed by a callback, not a reload: the table changed 20-45 s after
     * the click on the live site, then a settle pause (pageSettleMs) follows. Page 2 of a 150-row list starts at the last row of page 1.
     * Returns 'page n' or a short reason ('page not reached' when the page number
     * did not change after a click, for example past the last page).
     */
    async listPage(n) {
      const cur = pagerInput();
      if (!cur) return 'no pager';
      for (let guard = 0; guard < 100; guard++) {
        const now = currentPage();
        if (now === n) return 'page ' + n;
        if (now == null) return 'no pager';
        const btn = document.querySelector('[id$="_pagingControl__' + (now < n ? 'bForward' : 'bBack') + '"]');
        if (!btn) return 'no button';
        btn.click();
        let moved = false;
        // Clicking again would move one more page: an expired wait is waited once more instead.
        for (let i = 0; i < 2 * timing.pageWaitPolls; i++) {
          if (i === timing.pageWaitPolls) {   // slow site, retrying
            Cycle.slowWaits++;
            if (String(Cycle.openResult).indexOf('searching') === 0) Cycle.openResult = 'searching: slow site, retrying';
          }
          await sleep(timing.pollMs);
          if (currentPage() !== now) { moved = true; break; }
        }
        if (!moved) return 'page not reached';
        Cycle.paged = true;   // a page change by the pager also sets the URL fragment (observed)
        await sleep(timing.pageSettleMs);
      }
      return 'page not reached';
    },

    /**
     * Click the list's magnifier on file idx. The row must be on the list page shown.
     * opts.first: number of the first file when it is not 0 (used only without a name).
     */
    async openAt(idx, name, opts) {
      const found = Cycle.locate(idx, name, opts);
      if (!found) return 'row not on this list page';
      markOpening(idx);
      found.link.click();
      return 'clicked';
    },

    /**
     * Find the row of file idx on the list page shown, without clicking: scroll
     * its magnifier into view and mark it with the attribute data-elar-target="1"
     * (for the automation tool's find / read_page). Returns { link, file } or null.
     */
    locate(idx, name, opts) {
      const o = readJson('elarOpen', null);
      const want = name || (o && o.index === idx ? o.name : null);
      const first = opts && opts.first != null ? opts.first : Cycle.first;
      const link = rowLink(idx, want, first);
      if (!link) return null;
      Cycle.lastOpened = { index: idx, name: want ? baseName(want) : null, first: first || 0 };
      document.querySelectorAll('[data-elar-target]').forEach((el) => { if (el.removeAttribute) el.removeAttribute('data-elar-target'); });
      if (link.setAttribute) link.setAttribute('data-elar-target', '1');
      if (typeof link.scrollIntoView === 'function') link.scrollIntoView({ block: 'center' });
      const file = want ? baseName(want) : (Cycle.lastOpened.name || ('_' + fileNumber(idx, first)));
      return { link, file };
    },

    /**
     * Find file idx on any page of the list (from page 1 forward). Default: only
     * page with the pager's buttons (script paging worked on the live site), scroll
     * the row's magnifier into view, mark it (data-elar-target="1") and return
     * 'row ready: click the magnifier of <file>' WITHOUT clicking: Claude then
     * clicks it with a real mouse click through the automation tool (a script
     * click on a freshly loaded list reloaded the whole page on the live site;
     * observed, cause not proven). opts.scriptClick: true clicks by script and
     * returns 'clicked'; on page 1 of a list that was not paged yet (no URL
     * fragment) it first pages forward and back once (timing.primeFragment),
     * after which script clicks worked live; not on a list of one page (page 1
     * has fewer than rowsPerPage rows), where page 2 would be waited for in
     * vain. Each page change took 20-45 s on the live site (longer in slow
     * periods) plus a settle pause, so do not await this in a JavaScript-tool
     * call; poll Cycle.openResult instead.
     */
    async openAtAnyPage(idx, opts) {
      const maxPages = (opts && opts.maxPages) || 50;
      const o = opts || {};
      const ok = (x) => x === 'clicked' || String(x).indexOf('row ready') === 0;
      const tryHere = async () => {
        if (!o.scriptClick) {
          const f = Cycle.locate(idx, o.name, o);
          if (!f) return 'row not on this list page';
          markOpening(idx);
          return 'row ready: click the magnifier of ' + f.file;
        }
        if (timing.primeFragment && !Cycle.paged && currentPage() === 1 && !/#.*CurrentNode/.test(String(location.href))
          && document.querySelectorAll(SHOW_FILE).length >= timing.rowsPerPage && Cycle.locate(idx, o.name, o)) {
          const p2 = await Cycle.listPage(2);
          if (p2 === 'page 2') {
            const back = await Cycle.listPage(1);
            if (back !== 'page 1') return 'error: list page 1 not reached (' + back + ')';
          }
        }
        return Cycle.openAt(idx, o.name, o);
      };
      Cycle.openResult = 'searching';
      let r;
      try {
        if ((currentPage() || 1) > 1) {
          const p1 = await Cycle.listPage(1);
          if (p1 !== 'page 1') {
            r = 'error: list page 1 not reached (' + p1 + ')';
            Cycle.openResult = r;
            return r;
          }
        }
        r = await tryHere();
        for (let pages = 1; !ok(r) && r.indexOf('error') !== 0 && pages < maxPages; pages++) {
          const cur = currentPage();
          if (cur == null) { r = 'row not found (no pager)'; break; }
          if (document.querySelectorAll(SHOW_FILE).length < timing.rowsPerPage) {
            r = 'row not found on pages 1-' + cur + ' (last page)';
            break;
          }
          const p = await Cycle.listPage(cur + 1);
          if (p !== 'page ' + (cur + 1)) { r = 'row not found on pages 1-' + cur + ' (' + p + ')'; break; }
          r = await tryHere();
        }
        if (!ok(r) && r.indexOf('row not found') !== 0 && r.indexOf('error') !== 0) r = 'row not found within ' + maxPages + ' list pages';
      } catch (e) {
        r = 'error: ' + String((e && e.message) || e);
      }
      Cycle.openResult = r;
      return r;
    },

    /**
     * Start openAtAnyPage for the file saved by prepare(); returns at once. Poll
     * Cycle.openResult. Default: 'searching', then 'row ready: click the magnifier
     * of <file>' (Claude clicks it with a real mouse click, then calls
     * watchViewer() and polls openResult), or a reason ('row not found ...',
     * 'error: ...'). With { scriptClick: true }: the script clicks and waits for
     * the viewer itself: 'waiting for the viewer' (': slow site, retrying' after
     * viewerWaitMs), then 'viewer open' or 'viewer did not appear ...'.
     * Without a saved name the row is found by number with `first` (configure()).
     */
    reopen(opts) {
      const o = readJson('elarOpen', null);
      if (!o) return 'nothing saved: run prepare() first';
      const so = Object.assign({}, opts || {});
      if (!o.name && so.first == null && Cycle.first != null) so.first = Cycle.first;
      Cycle.openResult = 'searching';
      Cycle.reopenPromise = Cycle.openAtAnyPage(o.index, so).then(async (r) => {
        if (r !== 'clicked') return r;
        return Cycle.waitViewer(o.index, so.first != null ? { first: so.first } : undefined);
      });
      return 'searching for file ' + o.index;
    },

    /**
     * After Claude's real mouse click on the row: wait for the viewer in the
     * background (waitViewer) and return at once; poll openResult.
     */
    watchViewer(idx, opts) {
      const o = readJson('elarOpen', null);
      const want = idx == null ? (o ? o.index : null) : idx;
      if (want == null) return 'no file: pass the index';
      Cycle.openResult = 'waiting for the viewer';
      Cycle.reopenPromise = Cycle.waitViewer(want, opts);
      return 'waiting for the viewer on file ' + want;
    },

    /**
     * Wait until viewerAt(idx) is true: up to viewerWaitMs, then once more ('slow
     * site, retrying'). Sets openResult itself: 'viewer open' or the reason. When
     * it gives up, the 'elarOpening' marker is removed: the next reload is
     * Claude's own, not a page that reloaded on the click.
     */
    async waitViewer(idx, opts) {
      Cycle.openResult = 'waiting for the viewer';
      const t0 = Date.now();
      let extended = false;
      for (;;) {
        if (Cycle.viewerAt(idx, opts)) { Cycle.openResult = 'viewer open'; return Cycle.openResult; }
        if (Date.now() - t0 > timing.viewerWaitMs * (extended ? 2 : 1)) {
          if (extended) {
            clearOpening();
            Cycle.openResult = 'viewer did not appear (slow site, waited twice)';
            return Cycle.openResult;
          }
          extended = true;
          Cycle.slowWaits++;
          Cycle.openResult = 'waiting for the viewer: slow site, retrying';
        }
        await sleep(timing.pollMs);
      }
    },

    /**
     * True when the viewer is open, the combo box has items, idx is selected and
     * the selected item is the file of idx: it carries the name saved for idx
     * (by prepare() or by the last openAt), or, when no name is known, its
     * number is idx + first (opts.first, else the first used by the last openAt,
     * else 0). idx defaults to the file saved by prepare().
     */
    viewerAt(idx, opts) {
      const o = readJson('elarOpen', null);
      const want = idx == null ? (o ? o.index : null) : idx;
      const el = $id('FilesDropDownList');
      const c = combo();
      if (!(el && el.offsetParent && c && c.GetItemCount() > 0 && c.GetSelectedIndex() === want)) return false;
      const it = c.GetItem(want);
      const got = it ? baseName(it.text) : '';
      const lo = Cycle.lastOpened && Cycle.lastOpened.index === want ? Cycle.lastOpened : null;
      const name = (opts && opts.name ? baseName(opts.name) : null) || (o && o.index === want && o.name) || (lo && lo.name);
      let yes;
      if (name) yes = got === name;
      else {
        const first = opts && opts.first != null ? opts.first : (lo ? lo.first : (Cycle.first || 0));
        const m = /(\d+)$/.exec(got);
        yes = !!(m && Number(m[1]) === want + first);
      }
      if (yes) clearOpening();
      return yes;
    },

    /**
     * Re-evaluate the loader, restore the run and continue after the last saved
     * file. Refuses while a hard stop is kept (elarHardStop); after the owner's
     * decision: resume({ ownerCleared: true }).
     */
    async resume(opts) {
      if (SS.getItem('elarLast') === null) throw new Error('nothing saved: run prepare() first');
      const cleared = !!(opts && opts.ownerCleared);
      const held = SS.getItem('elarHardStop');
      if (held && !cleared) return 'refused: hard stop (' + held + '); the owner decides first, then resume({ ownerCleared: true })';
      if (!root.ElarDL) new Function(SS.getItem('elarCode'))();
      const D = root.__elarDL;
      const last = Number(SS.getItem('elarLast'));
      D.seenIds = new Map(readJson('elarSeen', []));
      D.log = readJson('elarLog', []);
      D.done = readJson('elarDone', []);
      D.errors = readJson('elarErrors', []);
      D.log.push('resumed after reload at ' + (last + 1));
      const cfg = readJson('elarCfg', {});
      const o = Object.assign({}, cfg, { start: last + 1, resume: true });
      if (cleared) o.ownerCleared = true;
      return root.ElarDL.start(o);
    },

    /** Remove every key this helper and the loader put into sessionStorage. */
    cleanup() {
      KEYS.forEach((k) => SS.removeItem(k));
      return 'cleaned';
    },
  };
  // Restore the timing overrides and `first` saved before a reload.
  const saved = readJson('elarCycleCfg', null);
  if (saved && typeof saved === 'object') {
    Object.keys(saved.timing || {}).forEach((k) => { if (k in TIMING_DEFAULTS) timing[k] = saved.timing[k]; });
    if (saved.first != null) Cycle.first = Number(saved.first);
  }
  // A magnifier click shortly before, in another page instance, and no viewer now:
  // the page reloaded instead of opening the viewer (observed on a fresh list).
  const opening = readJson('elarOpening', null);
  if (opening && opening.token !== root.__elarOpeningToken) {
    if (!viewerShown() && Date.now() - Number(opening.at || 0) < OPENING_MAX_AGE_MS) {
      Cycle.openResult = 'page reloaded on click';
      Cycle.reloadedOnClick = { index: opening.index };
    }
    clearOpening();
  }
  root.__elarCycle = Cycle;
})(typeof window !== 'undefined' ? window : globalThis);
