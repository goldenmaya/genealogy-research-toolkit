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
 *
 * Opening the viewer directly (openAt / openAtAnyPage return 'clicked'): the viewer appeared
 * 18-46 s after the click on the live site (its file box was still empty at 18 s), so poll
 * viewerAt(idx) for up to timing.viewerWaitMs (240 s), once more if the site is slow.
 *
 * Cycle (each step is a short JavaScript-tool call; nothing long is awaited):
 *   1. new Function(sessionStorage.getItem('elarCycleCode'))(); __elarCycle.prepare()
 *      // not awaited: waits for the file in progress (its render can take minutes), then reloads
 *   2. poll: typeof __elarCycle === 'undefined' ? 'reloaded' : __elarCycle.prepareResult
 *      until 'reloaded' (a new page has no __elarCycle); a reason string means it did not reload.
 *      Then wait 5-10 s; the tab must be on the list URL without a fragment
 *   3. new Function(sessionStorage.getItem('elarCycleCode'))();
 *      wait ~3 s after the page loads (a click on the magnifier earlier leaves the viewer's file box empty:
 *      then close it and navigate to the list URL again);
 *      __elarCycle.reopen()     // not awaited: walks the list pages until the saved file's row is found,
 *                               // clicks its magnifier and waits until viewerAt() (index and file name)
 *      poll __elarCycle.openResult until it is 'viewer open' (or a reason); each site wait is up to
 *      240 s, and an expired one shows ': slow site, retrying' and is waited once more
 *   4. await __elarCycle.resume()
 *
 * Nothing here prints ids, URLs or cookies; return values are short strings.
 */
(function (root) {
  'use strict';
  const SS = root.sessionStorage;
  const KEYS = ['elarCode', 'elarCycleCode', 'elarCfg', 'elarLast', 'elarDone', 'elarErrors', 'elarSeen', 'elarLog', 'elarOpen'];
  // Run settings carried across a reload; start and resume are set by resume().
  const CFG_KEYS = ['level', 'mode', 'end', 'prefix', 'pad', 'download', 'concurrency', 'quality', 'tileRetries',
    'tileTimeoutMs', 'singleTimeoutMs', 'navTimeoutMs', 'pageAttempts', 'settleMs', 'runStart', 'nonImageFiles',
    'pollMs', 'retryBaseMs', 'failPauseMs'];
  // Site waits, configurable via __elarCycle.timing. Observed on the live site: a list page
  // switch 20-45 s (15 s was too short), the viewer 18-46 s after the magnifier click on a
  // fresh page; in slow periods a viewer file switch took up to about 190 s. So each wait is
  // up to 240 s, and an expired wait is reported as 'slow site, retrying' and waited once more.
  // A list page with fewer than rowsPerPage magnifier rows is taken as the last page.
  const timing = { pollMs: 1000, pageWaitPolls: 240, pageSettleMs: 4000, viewerWaitMs: 240000, rowsPerPage: 150 };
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

  const Cycle = {
    KEYS,
    timing,
    openResult: null,
    lastOpened: null,
    slowWaits: 0,
    reopenPromise: null,
    _baseName: baseName,
    _rowMatches: rowMatches,

    prepareResult: null,
    preparePromise: null,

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
        await sleep(timing.pageSettleMs);
      }
      return 'page not reached';
    },

    /**
     * Click the list's magnifier on file idx. The row must be on the list page shown.
     * opts.first: number of the first file when it is not 0 (used only without a name).
     */
    async openAt(idx, name, opts) {
      const o = readJson('elarOpen', null);
      const want = name || (o && o.index === idx ? o.name : null);
      const first = opts && opts.first;
      const link = rowLink(idx, want, first);
      if (!link) return 'row not on this list page';
      Cycle.lastOpened = { index: idx, name: want ? baseName(want) : null, first: first || 0 };
      link.click();
      return 'clicked';
    },

    /**
     * Find file idx on any page of the list (from page 1 forward) and click its
     * magnifier. Each page change took 20-45 s on the live site (longer in slow periods) plus
     * a settle pause, so do not await this
     * in a JavaScript-tool call; poll Cycle.openResult instead.
     */
    async openAtAnyPage(idx, opts) {
      const maxPages = (opts && opts.maxPages) || 50;
      const o = opts || {};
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
        r = await Cycle.openAt(idx, o.name, o);
        for (let pages = 1; r !== 'clicked' && pages < maxPages; pages++) {
          const cur = currentPage();
          if (cur == null) { r = 'row not found (no pager)'; break; }
          if (document.querySelectorAll(SHOW_FILE).length < timing.rowsPerPage) {
            r = 'row not found on pages 1-' + cur + ' (last page)';
            break;
          }
          const p = await Cycle.listPage(cur + 1);
          if (p !== 'page ' + (cur + 1)) { r = 'row not found on pages 1-' + cur + ' (' + p + ')'; break; }
          r = await Cycle.openAt(idx, o.name, o);
        }
        if (r !== 'clicked' && r.indexOf('row not found') !== 0) r = 'row not found within ' + maxPages + ' list pages';
      } catch (e) {
        r = 'error: ' + String((e && e.message) || e);
      }
      Cycle.openResult = r;
      return r;
    },

    /**
     * Start openAtAnyPage for the file saved by prepare() and wait for the viewer
     * to show it; returns at once. Poll Cycle.openResult: 'searching', 'waiting
     * for the viewer' (with ': slow site, retrying' after viewerWaitMs), then
     * 'viewer open', or a reason ('row not found ...', 'viewer did not appear ...',
     * 'error: ...').
     */
    reopen() {
      const o = readJson('elarOpen', null);
      if (!o) return 'nothing saved: run prepare() first';
      Cycle.openResult = 'searching';
      Cycle.reopenPromise = Cycle.openAtAnyPage(o.index).then(async (r) => {
        if (r !== 'clicked') return r;
        const res = await Cycle.waitViewer(o.index);
        Cycle.openResult = res;
        return res;
      });
      return 'searching for file ' + o.index;
    },

    /** Wait until viewerAt(idx) is true: up to viewerWaitMs, then once more ('slow site, retrying'). */
    async waitViewer(idx, opts) {
      Cycle.openResult = 'waiting for the viewer';
      const t0 = Date.now();
      let extended = false;
      for (;;) {
        if (Cycle.viewerAt(idx, opts)) return 'viewer open';
        if (Date.now() - t0 > timing.viewerWaitMs * (extended ? 2 : 1)) {
          if (extended) return 'viewer did not appear (slow site, waited twice)';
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
      if (name) return got === name;
      const first = opts && opts.first != null ? opts.first : (lo ? lo.first : 0);
      const m = /(\d+)$/.exec(got);
      return !!(m && Number(m[1]) === want + first);
    },

    /** Re-evaluate the loader, restore the run and continue after the last saved file. */
    async resume() {
      if (SS.getItem('elarLast') === null) throw new Error('nothing saved: run prepare() first');
      if (!root.ElarDL) new Function(SS.getItem('elarCode'))();
      const D = root.__elarDL;
      const last = Number(SS.getItem('elarLast'));
      D.seenIds = new Map(readJson('elarSeen', []));
      D.log = readJson('elarLog', []);
      D.done = readJson('elarDone', []);
      D.errors = readJson('elarErrors', []);
      D.log.push('resumed after reload at ' + (last + 1));
      const cfg = readJson('elarCfg', {});
      return root.ElarDL.start(Object.assign({}, cfg, { start: last + 1, resume: true }));
    },

    /** Remove every key this helper and the loader put into sessionStorage. */
    cleanup() {
      KEYS.forEach((k) => SS.removeItem(k));
      return 'cleaned';
    },
  };
  root.__elarCycle = Cycle;
})(typeof window !== 'undefined' ? window : globalThis);
