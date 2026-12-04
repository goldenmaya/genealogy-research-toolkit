/*
 * ELAR (AIS "ELAR", the "guide to the fonds" reading-room sites) in-page scan downloader.
 *
 * Paste the whole file into the page (one javascript call), then start a run
 * WITHOUT awaiting it and poll the state with short calls:
 *
 *   ElarDL.start({ level: 13 });   // background promise, returns immediately
 *   ElarDL.status();               // numbers and statuses only
 *   ElarDL.stopAfterSave();        // finish the file in progress, then stop (use this)
 *   ElarDL.stop();                 // stop at the next check; a file switch in progress is abandoned
 *   ElarDL.probeLevels({ levels: [12, 13, 14] });  // native level probe (not awaited)
 *   ElarDL.probeResult();          // poll: null, { status: 'probing' } or the result
 *
 * After a hard stop (HTTP 401/403/429, an HTML page instead of an image) start()
 * refuses until the owner has decided; then start({ ..., ownerCleared: true }).
 * The hard stop is also kept in sessionStorage (elarHardStop), so a reload does
 * not clear it.
 *
 * The page must be the storage file list of one case with the file viewer
 * (Seadragon / Deep Zoom) open, under the user's own signed-in session.
 * The server serves tiles only for the file currently shown in the viewer, so
 * files are processed strictly one after another: navigate with the viewer's
 * own "next file" button, wait until the viewer's tile source points to the
 * new file, then fetch one zoom level of it and hand the JPEG to the
 * browser's normal download. Default mode 'single' asks the tile endpoint for
 * the whole level in one tile (tileSize = next power of two) and saves the
 * server's JPEG byte for byte; mode 'tiles' fetches the viewer's own grid and
 * stitches it on a canvas.
 *
 * Pure helpers live in ElarCore and are exported for Node tests.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- pure core
  const ElarCore = {
    /** Size of the image at a Deep Zoom level (Seadragon formula, ceil). */
    levelSize(full, maxLevel, level) {
      if (level > maxLevel || level < 0) throw new Error('level out of range');
      return Math.ceil(full / Math.pow(2, maxLevel - level));
    },

    /** Highest level of a pyramid whose largest side is `maxDim`. */
    maxLevelFor(maxDim) {
      return Math.ceil(Math.log2(maxDim));
    },

    /** Tile size that covers a whole level image of w x h in one tile. */
    singleTileSize(w, h) {
      return Math.pow(2, Math.ceil(Math.log2(Math.max(w, h, 1))));
    },

    /** True when a JPEG ends with the EOI marker (allowing zero padding). */
    jpegComplete(bytes) {
      if (!bytes) return false;
      let n = bytes.length;
      while (n > 0 && bytes[n - 1] === 0) n--;
      return n >= 4 && bytes[n - 2] === 0xff && bytes[n - 1] === 0xd9;
    },

    /** Number of tile columns and rows for a level image of w x h. */
    grid(w, h, tileSize) {
      return { cols: Math.ceil(w / tileSize), rows: Math.ceil(h / tileSize) };
    },

    /**
     * Net contribution of each tile along one axis, given the actual tile
     * extents along that axis (overlap pixels removed on inner edges).
     */
    contributions(extents, overlap) {
      const n = extents.length;
      return extents.map((e, i) => e - (i > 0 ? overlap : 0) - (i < n - 1 ? overlap : 0));
    },

    /**
     * Layout of a mosaic from actual tile extents along x (row 0) and y
     * (column 0). Returns total size and the draw offset of each tile
     * (a tile with a leading overlap starts `overlap` pixels before its
     * net area, so the overlap pixel is drawn over identical content).
     */
    layout(colWidths, rowHeights, overlap) {
      const axis = (ext) => {
        const c = ElarCore.contributions(ext, overlap);
        const offs = [];
        let acc = 0;
        for (let i = 0; i < ext.length; i++) {
          offs.push(acc - (i > 0 ? overlap : 0));
          acc += c[i];
        }
        return { total: acc, offs, contrib: c };
      };
      const ax = axis(colWidths);
      const ay = axis(rowHeights);
      return { width: ax.total, height: ay.total, dx: ax.offs, dy: ay.offs, cx: ax.contrib, cy: ay.contrib };
    },

    /** Expected extent of tile i along an axis of length `len`. */
    expectedExtent(len, tileSize, overlap, i, n) {
      const start = i * tileSize;
      const end = Math.min(len, start + tileSize);
      return end - start + (i > 0 ? overlap : 0) + (i < n - 1 ? overlap : 0);
    },

    /** Width/height from JPEG SOFn marker; null when bytes are not a JPEG. */
    jpegSize(bytes) {
      const b = bytes;
      if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        const len = (b[i + 2] << 8) | b[i + 3];
        const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
        if (isSof) {
          return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
        }
        if (len < 2) return null;
        i += 2 + len;
      }
      return null;
    },

    /** File system friendly output name. */
    outputName(viewerName, index, opts) {
      const o = opts || {};
      if (o.prefix) {
        const pad = o.pad || 4;
        return o.prefix + String(index).padStart(pad, '0') + '.jpg';
      }
      let base = String(viewerName || '').split(/[\\/]/).pop().trim();
      if (!base) base = 'file_' + String(index).padStart(o.pad || 4, '0');
      base = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_');
      if (!/\.jpe?g$/i.test(base)) base = base.replace(/\.[A-Za-z0-9]{1,5}$/, '') + '.jpg';
      return base;
    },

    /**
     * Kind of a tile response body: 'jpeg' (starts with SOI), 'html' (an HTML
     * document: a sign-in page, a captcha or an access message), 'text' (any
     * other short text, such as the site's error for a file not shown in the
     * viewer) or 'other'. The content type is reported by the server but not
     * trusted alone: a handler's short text error may also be labelled text/html.
     */
    classifyBody(bytes, contentType) {
      if (bytes && bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
      const head = bytes ? String.fromCharCode.apply(null, Array.from(bytes.subarray(0, 512))).toLowerCase() : '';
      if (/<!doctype html|<html[\s>]|<body[\s>]|<form[\s>]|<head[\s>]/.test(head)) return 'html';
      const ct = String(contentType || '').toLowerCase();
      if (/^text\/|json|xml/.test(ct)) return 'text';
      if (head.length && !/[\x00-\x08\x0e-\x1f]/.test(head)) return 'text';
      return 'other';
    },

    /**
     * Mean absolute difference of the gray values of two RGBA pixel buffers of
     * the same size (gray = (r + g + b) / 3). Used by the native level probe:
     * `a` is a tile, `b` the same tile shrunk to half size and enlarged back.
     */
    meanAbsDiff(a, b) {
      if (!a || !b || a.length !== b.length || a.length % 4 !== 0 || a.length === 0) throw new Error('pixel buffers differ');
      let sum = 0;
      for (let i = 0; i < a.length; i += 4) {
        sum += Math.abs((a[i] + a[i + 1] + a[i + 2]) - (b[i] + b[i + 1] + b[i + 2])) / 3;
      }
      return sum / (a.length / 4);
    },

    /**
     * Suggested native level from probe scores [{ level, score, tiles?, note? }]:
     * the highest level whose score (the best of its tiles) is at least
     * `threshold` (default 1.0, between the upscale floor of about 0.7 and the
     * 1.3 or more of a level with real detail measured on the first site tested).
     * null when no level passes. With a suggestion, `ambiguous` is true when
     *   - the suggested level's score is near the threshold (under 1.25 times it), or
     *   - the level directly above the suggested one was not shown to be an
     *     upscale: it was not probed, or its score is not under 0.8 times the
     *     threshold (a level above the pyramid's top counts as shown).
     * Without one, it is true when a score lies between 0.8 times the threshold
     * and the threshold. Tiles of one level that disagree do not count: on the
     * live site the side tiles of the native level fell on paper margins and
     * scored under the threshold while the middle tile scored 1.78.
     * When ambiguous, probe more levels or another file before deciding.
     */
    suggestNative(scores, threshold) {
      const thr = threshold == null ? 1.0 : threshold;
      const ok = scores.filter((s) => Number.isFinite(s.score));
      const pass = ok.filter((s) => s.score >= thr).map((s) => s.level);
      const suggested = pass.length ? Math.max.apply(null, pass) : null;
      let ambiguous;
      if (suggested == null) {
        ambiguous = ok.some((s) => s.score >= 0.8 * thr && s.score < thr);
      } else {
        const own = ok.find((s) => s.level === suggested);
        const above = scores.find((s) => s.level === suggested + 1);
        const shown = !!above && (above.note === 'above the top level' || (Number.isFinite(above.score) && above.score < 0.8 * thr));
        ambiguous = own.score < 1.25 * thr || !shown;
      }
      return { suggestedNative: suggested, threshold: thr, ambiguous };
    },

    /** Tile columns to probe on a level: at 1/4, 1/2 and 3/4 of the width, without repeats. */
    probeColumns(lw, tileSize, cols) {
      const xs = [];
      for (const f of [0.25, 0.5, 0.75]) {
        const x = Math.min(cols - 1, Math.floor((lw * f) / tileSize));
        if (xs.indexOf(x) === -1) xs.push(x);
      }
      return xs;
    },

    /** Indices start..end inclusive, clamped to [0, count-1]. */
    indexRange(start, end, count) {
      const s = Math.max(0, start == null ? 0 : start);
      const e = Math.min(count - 1, end == null ? count - 1 : end);
      const out = [];
      for (let i = s; i <= e; i++) out.push(i);
      return out;
    },
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ElarCore };
  }
  if (typeof root.document === 'undefined') return;

  // ------------------------------------------------------------ browser part
  const DEFAULTS = {
    level: 13,            // Deep Zoom level to save; clamped to the pyramid
    mode: 'single',       // 'single': one request for the whole level image,
                          //   saved byte for byte; 'tiles': fetch the viewer's
                          //   tile grid and stitch it (much slower, re-encodes)
    concurrency: 4,       // parallel tile requests in 'tiles' mode (keep it low)
    start: 0,             // first file index (0-based, viewer order)
    end: null,            // last file index, inclusive; null = last file
    prefix: '',           // '' = use the viewer's file name
    pad: 4,
    quality: 0.95,        // JPEG quality of the stitched image
    tileRetries: 3,
    tileTimeoutMs: 300000,   // one tile request (tiles mode, level probe); as slow as a file render in slow periods
    singleTimeoutMs: 300000, // whole level image; render up to about 167 s observed in slow periods
    navTimeoutMs: 300000,    // one file switch; up to about 190 s observed in slow periods
                             // (an expired wait is logged 'slow site, retrying' and waited once more)
    pageAttempts: 2,      // re-navigate and retry a file once on failure
    settleMs: 500,        // pause before re-checking that the viewer stayed on the file
    download: true,       // false = stitch and measure only
    nonImageFiles: 2,     // hard stop after this many files in a row failed with non-JPEG data
    failedFilesStop: 3,   // stop (status 'stopped', stopReason) after this many files in a row failed:
                          //   a long server outage; Claude pauses and resumes with the reload cycle
    maxWalk: 10,          // refuse a file switch that needs more "next"/"previous" presses than this
    pollMs: 500,          // poll interval while waiting for a file switch
    retryBaseMs: 2000,    // back-off before a request retry: retryBaseMs * 2^attempt
    failPauseMs: 5000,    // pause after a failed attempt on a file
    seedWaitMs: 5000,     // wait for the file id of the file already shown (no switch needed)
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $id = (suffix) => document.querySelector('[id$="_storageViewerControl_' + suffix + '"]');

  function combo() {
    const el = $id('FilesDropDownList');
    if (!el || typeof root.ASPxClientControl === 'undefined') return null;
    return root.ASPxClientControl.GetControlCollection().Get(el.id) || null;
  }

  /** The viewer's file box exists and is shown (offsetParent is null when it or the dialog is hidden). */
  function viewerVisible() {
    const el = $id('FilesDropDownList');
    return !!(el && el.offsetParent && combo());
  }

  function viewerSource() {
    const v = root.seadragonviewer;
    const s = v && v.source;
    if (!s || !s.dimensions) return null;
    return {
      width: s.dimensions.x, height: s.dimensions.y,
      maxLevel: s.maxLevel, tileSize: s.tileSize, overlap: s.tileOverlap,
    };
  }

  /**
   * id of the file the viewer currently shows, read from the viewer's own
   * tile source (its getTileUrl). Resource timing is not reliable for this:
   * tiles served from the memory cache produce no entries.
   */
  function currentSourceId() {
    const v = root.seadragonviewer;
    const s = v && v.source;
    if (!s || typeof s.getTileUrl !== 'function') return null;
    try {
      return new URL(String(s.getTileUrl(0, 0, 0)), location.href).searchParams.get('id');
    } catch (e) {
      return null;
    }
  }

  function tileUrl(fileId, level, x, y, tileSize, overlap) {
    const p = new URLSearchParams({
      level: String(level), x: String(x), y: String(y),
      tileSize: String(tileSize), tileOverlap: String(overlap),
      id: fileId, page: '0', rotation: '0', searchtext: '',
    });
    return '/Pages/ImageFile.ashx?' + p.toString();
  }

  const S = root.__elarDL || (root.__elarDL = {});

  function log(msg) {
    S.log = S.log || [];
    S.log.push(new Date().toISOString().slice(11, 19) + ' ' + msg);
    if (S.log.length > 200) S.log.shift();
  }

  /** Hard stop for the whole run; also kept in sessionStorage so a reload does not clear it. */
  function setHardStop(reason) {
    S.hardStop = reason;
    try { if (root.sessionStorage) root.sessionStorage.setItem('elarHardStop', reason); } catch (e) { /* storage blocked */ }
  }

  function savedHardStop() {
    try { return root.sessionStorage ? root.sessionStorage.getItem('elarHardStop') : null; } catch (e) { return null; }
  }

  /**
   * Newest file id the viewer itself requested tiles for (an <img> entry in
   * resource timing) since `sinceMs` (performance.now() time), or null.
   * The viewer starts loading the new file's tiles seconds after the switch,
   * while `seadragonviewer.source` may lag behind by a minute or more.
   * Revisited files can come from the memory cache and produce no entries,
   * so this is only the fast path; the tile source is the fallback.
   */
  function newestViewerImgId(sinceMs) {
    const es = performance.getEntriesByType('resource');
    for (let i = es.length - 1; i >= 0; i--) {
      const e = es[i];
      if (e.startTime < sinceMs) break;
      if (e.initiatorType === 'img' && e.name.indexOf('ImageFile.ashx') !== -1) {
        try { return new URL(e.name).searchParams.get('id'); } catch (err) { return null; }
      }
    }
    return null;
  }

  /**
   * Press one viewer button and wait until the combo box shows `expectIdx`
   * and the viewer works on a file id that is new in this run, or that was
   * seen before for this same index only. An id already seen for another
   * index (a late tile request of a previous file, or a lagging tile source)
   * is never accepted. After the settle pause the index is read again and
   * must be unchanged.
   */
  async function step(btnName, expectIdx) {
    const prevId = S.fileId || currentSourceId();
    const okId = (id) => {
      if (!id || id === prevId) return false;
      const seenFor = S.seenIds.get(id);
      return seenFor === undefined || seenFor === expectIdx;
    };
    if (!viewerVisible()) throw new Error('viewer closed before the file switch');
    performance.setResourceTimingBufferSize(Math.max(5000, performance.getEntriesByType('resource').length + 1000));
    const clickAt = performance.now();
    $id(btnName).click();
    const t0 = Date.now();
    let extended = false;
    let hidden = 0;
    for (;;) {
      await sleep(S.cfg.pollMs);
      if (S.stop) throw new Error('stopped');
      // The viewer closed (for example with its own close button): the file box is gone or
      // hidden while the combo object may still answer. Three polls in a row, not one, so that a
      // short re-render during the switch does not count; then stop within seconds, not after
      // the whole navigation wait.
      if (!viewerVisible()) {
        if (++hidden >= 3) throw new Error('viewer closed during the file switch');
      } else hidden = 0;
      const c = combo();
      if (c && c.GetSelectedIndex() === expectIdx) {
        const fromSource = currentSourceId();
        const fromImg = newestViewerImgId(clickAt);
        const id = okId(fromSource) ? fromSource : (okId(fromImg) ? fromImg : null);
        if (id) {
          await sleep(S.cfg.settleMs);
          const c2 = combo();
          if (c2 && c2.GetSelectedIndex() === expectIdx) {
            S.seenIds.set(id, expectIdx);
            S.fileId = id;
            S.fileIdx = expectIdx;
            S.idVia = id === fromSource ? 'source' : 'img';
            return;
          }
        }
      }
      if (Date.now() - t0 > S.cfg.navTimeoutMs * (extended ? 2 : 1)) {
        if (extended) throw new Error('navigation timeout (slow site, waited twice)');
        // Clicking again would move one more file: wait once more instead.
        extended = true;
        slowWait('file switch to ' + expectIdx);
      }
    }
  }

  /** An expired wait on the site: counted, logged, then waited once more by the caller. */
  function slowWait(what) {
    S.slowWaits = (S.slowWaits || 0) + 1;
    log(what + ': slow site, retrying (waiting once more)');
  }

  /**
   * id of the file already shown at index `idx` without a switch: the tile
   * source, else the newest tile the viewer requested, read twice a settle
   * pause apart and only while the combo box stays on idx. An id seen in this
   * run for another index is not accepted. Waits up to seedWaitMs; null when
   * nothing reliable was found.
   */
  async function seedShown(idx) {
    const t0 = Date.now();
    const okFor = (id) => !!id && (S.seenIds.get(id) === undefined || S.seenIds.get(id) === idx);
    for (;;) {
      const c = combo();
      if (!c || c.GetSelectedIndex() !== idx) return null;
      const id = currentSourceId() || newestViewerImgId(0);
      if (okFor(id)) {
        await sleep(S.cfg.settleMs);
        const c2 = combo();
        const again = currentSourceId() || newestViewerImgId(0);
        if (c2 && c2.GetSelectedIndex() === idx && again === id) {
          S.seenIds.set(id, idx);
          S.fileId = id; S.fileIdx = idx; S.idVia = 'shown';
          return id;
        }
      }
      if (Date.now() - t0 > S.cfg.seedWaitMs) return null;
      await sleep(S.cfg.pollMs);
    }
  }

  /**
   * Bring file `target` into the viewer and learn its tile id from the
   * viewer's own requests. `reload` forces a round trip through a neighbour
   * so that the server-side "current file" is set again. When the viewer
   * already shows `target` and its id is not known yet, the id is read from
   * the viewer itself (no switch); only if that fails is a round trip made.
   * A one-file case has no neighbour: its id is always read from the viewer.
   * A target more than cfg.maxWalk presses of "next"/"previous" away is refused
   * (error with `fatal: true`): every press is a slow server callback, so the
   * viewer is opened on that file from the list instead (openAtAnyPage).
   */
  async function navigateTo(target, reload) {
    const cb = combo();
    if (!cb) throw new Error('viewer combo not found (is the file viewer open?)');
    const last = cb.GetItemCount() - 1;
    let cur = cb.GetSelectedIndex();
    const maxWalk = S.cfg && S.cfg.maxWalk != null ? S.cfg.maxWalk : DEFAULTS.maxWalk;
    const presses = target === 0 || target === last ? 1 : Math.abs(target - cur);
    if (cur !== target && presses > maxWalk) {
      const err = new Error('long walk refused: file ' + target + ' is ' + presses + ' presses of "next"/"previous" away from file '
        + cur + ' (more than ' + maxWalk + '); open the viewer on file ' + target + ' from the list (__elarCycle.openAtAnyPage)');
      err.fatal = true;
      throw err;
    }
    if (cur === target && S.fileId && S.fileIdx === target && !reload) return;
    if (cur === target && (!reload || last === 0)) {
      if (await seedShown(target)) return;
    }
    if (cur === target) {                         // id unknown or reload: leave and come back
      if (target < last) { await step('ForwardBtn', target + 1); cur = target + 1; }
      else if (target > 0) { await step('BackBtn', target - 1); cur = target - 1; }
      else throw new Error('one-file case: the file id could not be read from the viewer; reopen the viewer');
    }
    while (cur !== target) {
      if (S.stop) throw new Error('stopped');
      if (target === 0) { await step('ToFirstFileBtn', 0); cur = 0; }
      else if (target === last) { await step('ToLastBtn', last); cur = last; }
      else if (target > cur) { await step('ForwardBtn', cur + 1); cur += 1; }
      else { await step('BackBtn', cur - 1); cur -= 1; }
    }
  }

  /**
   * One tile request with retries. HTTP 401/403/429 and an HTML document
   * instead of an image with a 2xx status (a sign-in page, a captcha or an
   * access message served with HTTP 200) are hard stops for the whole run.
   * An HTML body with another status (a 500/502/503/504 gateway page) is
   * retried like any other server error. Other non-JPEG data (the site's short
   * text error) is retried; the error thrown after the last retry carries
   * `nonImage: true` so that run() can count such files.
   */
  async function fetchTile(url, timeoutMs) {
    let lastErr = '';
    let nonImage = false;
    for (let a = 0; a <= S.cfg.tileRetries; a++) {
      if (S.stop) throw new Error('stopped');
      try {
        const r = await fetch(url, { credentials: 'same-origin', signal: AbortSignal.timeout(timeoutMs || S.cfg.tileTimeoutMs) });
        if (r.status === 401 || r.status === 403 || r.status === 429) {
          setHardStop('HTTP ' + r.status);
          throw new Error('hard stop: HTTP ' + r.status);
        }
        const buf = new Uint8Array(await r.arrayBuffer());
        const ct = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
        const kind = ElarCore.classifyBody(buf, ct);
        if (kind !== 'jpeg') {
          // Only the kind, the content type and the length: never the body or the URL.
          S.lastNonImage = { kind, contentType: String(ct).split(';')[0].slice(0, 40), bytes: buf.length, http: r.status };
        }
        if (kind === 'html' && r.ok) {
          setHardStop('non-image responses');
          throw new Error('hard stop: an HTML page instead of an image (sign-in, captcha or access message?)');
        }
        const size = ElarCore.jpegSize(buf);
        if (r.ok && size && ElarCore.jpegComplete(buf)) return { buf, size };
        nonImage = r.ok && kind !== 'jpeg';
        lastErr = r.ok ? 'not a complete JPEG (' + buf.length + ' bytes)' : 'HTTP ' + r.status;
      } catch (e) {
        if (S.hardStop) throw e;
        nonImage = false;
        lastErr = String(e && e.name === 'TimeoutError' ? 'timeout' : (e && e.message) || e);
      }
      S.tileRetriesUsed = (S.tileRetriesUsed || 0) + 1;
      if (a < S.cfg.tileRetries) await sleep(S.cfg.retryBaseMs * Math.pow(2, a));
    }
    const err = new Error('tile failed: ' + lastErr);
    if (nonImage) err.nonImage = true;
    throw err;
  }

  function triggerDownload(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    const t = setTimeout(() => URL.revokeObjectURL(url), 60000);
    if (t && t.unref) t.unref();   // Node tests only; a browser returns a number
  }

  /**
   * One request for the whole level image; the server's JPEG is saved as is.
   * The tile source may still describe the previous file (it lags behind the
   * switch), so only the long side is checked: ELAR normalizes every file's
   * long side to the same declared value, so the level's long side is known.
   */
  async function fetchSingle(fileId, level, lw, lh, src) {
    const longSide = Math.max(lw, lh);
    const ts = ElarCore.singleTileSize(longSide, longSide);
    S.page.tilesTotal = 1;
    const t = await fetchTile(tileUrl(fileId, level, 0, 0, ts, src.overlap), S.cfg.singleTimeoutMs);
    S.page.tilesDone = 1;
    if (Math.abs(Math.max(t.size.width, t.size.height) - longSide) > 1) {
      throw new Error('single image ' + t.size.width + 'x' + t.size.height + ' long side expected about ' + longSide);
    }
    return { blob: new Blob([t.buf], { type: 'image/jpeg' }), width: t.size.width, height: t.size.height, cols: 1, rows: 1 };
  }

  /** The viewer's own tile grid, stitched on a canvas and re-encoded. */
  async function fetchStitched(fileId, level, lw, lh, src) {
    const cfg = S.cfg;
    const { cols, rows } = ElarCore.grid(lw, lh, src.tileSize);
    const jobs = [];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) jobs.push({ x, y });
    const tiles = new Map();
    let next = 0;
    S.page.tilesTotal = jobs.length;
    async function worker() {
      while (next < jobs.length) {
        const j = jobs[next++];
        const t = await fetchTile(tileUrl(fileId, level, j.x, j.y, src.tileSize, src.overlap));
        tiles.set(j.x + ',' + j.y, t);
        S.page.tilesDone++;
      }
    }
    await Promise.all(Array.from({ length: Math.min(cfg.concurrency, jobs.length) }, worker));

    const colW = [], rowH = [];
    for (let x = 0; x < cols; x++) colW.push(tiles.get(x + ',0').size.width);
    for (let y = 0; y < rows; y++) rowH.push(tiles.get('0,' + y).size.height);
    const anomalies = [];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const s = tiles.get(x + ',' + y).size;
      if (s.width !== colW[x] || s.height !== rowH[y]) anomalies.push('tile ' + x + ',' + y + ' size mismatch');
    }
    for (let x = 0; x < cols; x++) {
      const e = ElarCore.expectedExtent(lw, src.tileSize, src.overlap, x, cols);
      if (Math.abs(e - colW[x]) > 1) anomalies.push('col ' + x + ' width ' + colW[x] + ' expected ' + e);
    }
    for (let y = 0; y < rows; y++) {
      const e = ElarCore.expectedExtent(lh, src.tileSize, src.overlap, y, rows);
      if (Math.abs(e - rowH[y]) > 1) anomalies.push('row ' + y + ' height ' + rowH[y] + ' expected ' + e);
    }
    if (anomalies.length) throw new Error('grid anomaly: ' + anomalies.slice(0, 3).join('; '));

    const L = ElarCore.layout(colW, rowH, src.overlap);
    let canvas = new OffscreenCanvas(L.width, L.height);
    let ctx = canvas.getContext('2d');
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const key = x + ',' + y;
      const bm = await createImageBitmap(new Blob([tiles.get(key).buf], { type: 'image/jpeg' }));
      ctx.drawImage(bm, L.dx[x], L.dy[y]);
      bm.close();
      tiles.delete(key);
    }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: cfg.quality });
    canvas.width = 1; canvas.height = 1; canvas = null; ctx = null;
    return { blob, width: L.width, height: L.height, cols, rows };
  }

  async function savePage(index) {
    const cfg = S.cfg;
    if (cfg.mode === 'tiles') {
      // The tile grid needs this file's exact size: wait for the tile source.
      const t0 = Date.now();
      let extended = false;
      while (currentSourceId() !== S.fileId) {
        if (S.stop) throw new Error('stopped');
        if (Date.now() - t0 > cfg.navTimeoutMs * (extended ? 2 : 1)) {
          if (extended) throw new Error('tile source did not switch (slow site, waited twice)');
          extended = true;
          slowWait('tile source of file ' + index);
        }
        await sleep(Math.min(1000, cfg.pollMs * 2));
      }
    }
    const src = viewerSource();
    if (!src) throw new Error('viewer source not available');
    const level = Math.min(cfg.level, src.maxLevel);
    const lw = ElarCore.levelSize(src.width, src.maxLevel, level);
    const lh = ElarCore.levelSize(src.height, src.maxLevel, level);
    const fileId = S.fileId;
    S.page = { index, tilesTotal: 0, tilesDone: 0 };
    const img = cfg.mode === 'tiles'
      ? await fetchStitched(fileId, level, lw, lh, src)
      : await fetchSingle(fileId, level, lw, lh, src);

    // The viewer must still show the same file, otherwise the image may be stale.
    // A lagging source may still name an earlier file; an unseen id means a new switch.
    const now = currentSourceId();
    if (now && now !== fileId && !S.seenIds.has(now)) throw new Error('viewer switched files during download');
    if (combo().GetSelectedIndex() !== index) throw new Error('viewer index changed during download');

    const name = ElarCore.outputName(combo().GetItem(index).text, index, cfg);
    if (cfg.download) triggerDownload(img.blob, name);
    return { index, name, level, mode: cfg.mode, width: img.width, height: img.height, cols: img.cols, rows: img.rows,
      bytes: img.blob.size, maxLevel: src.maxLevel, idVia: S.idVia || null };
  }

  async function run() {
    const cb = combo();
    if (!cb) throw new Error('viewer combo not found (is the file viewer open?)');
    const count = cb.GetItemCount();
    const idxs = ElarCore.indexRange(S.cfg.start, S.cfg.end, count);
    // The whole run range: from the run's first file (kept across resumes) to its end.
    S.total = ElarCore.indexRange(Math.min(S.cfg.runStart, S.cfg.start), S.cfg.end, count).length;
    for (const i of idxs) {
      if (S.done.some((d) => d.index === i)) continue;
      // stopAfterSave(): no file is in progress here, so stop before the next one.
      if (S.stopAfterSave) { S.stoppedAfterSave = true; return; }
      let ok = false;
      let nonImage = false;
      for (let a = 1; a <= S.cfg.pageAttempts && !ok; a++) {
        if (S.stop || S.hardStop) return;
        const t0 = Date.now();
        try {
          S.current = i;
          await navigateTo(i, a > 1);
          const t1 = Date.now();
          const r = await savePage(i);
          r.navSeconds = Math.round((t1 - t0) / 1000);
          r.renderSeconds = Math.round((Date.now() - t1) / 1000);
          r.seconds = Math.round((Date.now() - t0) / 1000);
          if (a > 1) r.retriedNavigation = true;
          S.done.push(r);
          S.errors = S.errors.filter((e) => e.index !== i);   // an earlier failure of this file is resolved
          S.nonImageFails = 0;
          S.failedFiles = 0;
          ok = true;
          log('saved ' + i + ' ' + r.width + 'x' + r.height + ' nav ' + r.navSeconds + 's fetch ' + r.renderSeconds + 's');
        } catch (e) {
          const msg = String((e && e.message) || e);
          log('file ' + i + ' attempt ' + a + ': ' + msg);
          if (S.stop || S.hardStop) return;
          if (e && e.fatal) throw e;   // for example a long walk: retrying cannot help
          // The viewer was closed (its file box is gone or hidden, or the page changed): every
          // further attempt would fail at once.
          if (!viewerVisible()) { log('viewer closed: run stopped'); throw new Error('viewer closed'); }
          nonImage = !!(e && e.nonImage);
          if (a === S.cfg.pageAttempts) {
            S.errors = S.errors.filter((x) => x.index !== i);
            S.errors.push({ index: i, error: msg });
            S.nonImageFails = nonImage ? (S.nonImageFails || 0) + 1 : 0;
            if (S.nonImageFails >= S.cfg.nonImageFiles) {
              setHardStop('non-image responses');
              log('hard stop: ' + S.nonImageFails + ' files in a row failed with non-image data');
              return;
            }
            S.failedFiles = (S.failedFiles || 0) + 1;
            if (S.cfg.failedFilesStop && S.failedFiles >= S.cfg.failedFilesStop) {
              // A long outage (HTTP 5xx, timeouts): stop instead of failing file after file.
              S.stopReason = 'server errors, pause and retry later';
              log('stopped: ' + S.failedFiles + ' files in a row failed (' + S.stopReason + ')');
              return;
            }
          } else {
            await sleep(S.cfg.failPauseMs);
          }
        }
      }
    }
  }

  /** Decode a JPEG into RGBA pixels; returns { data, w, h } and the bitmap. */
  async function pixels(buf) {
    const bm = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
    const w = bm.width, h = bm.height;
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.drawImage(bm, 0, 0);
    return { data: ctx.getImageData(0, 0, w, h).data, w, h, bm };
  }

  /** Tile vs the same tile shrunk to half size and enlarged back on a canvas. */
  async function roundTripScore(buf) {
    const p = await pixels(buf);
    const hw = Math.max(1, Math.ceil(p.w / 2)), hh = Math.max(1, Math.ceil(p.h / 2));
    const half = new OffscreenCanvas(hw, hh);
    half.getContext('2d').drawImage(p.bm, 0, 0, hw, hh);
    const up = new OffscreenCanvas(p.w, p.h);
    const uctx = up.getContext('2d');
    uctx.drawImage(half, 0, 0, p.w, p.h);
    const back = uctx.getImageData(0, 0, p.w, p.h).data;
    p.bm.close();
    return { score: ElarCore.meanAbsDiff(p.data, back), w: p.w, h: p.h };
  }

  /**
   * Native level probe: up to three tiles (the viewer's tile size, 800 px on
   * the sites tested) per level, at 1/4, 1/2 and 3/4 of the width and the
   * middle of the height, fetched in parallel and each scored by
   * roundTripScore; the level's score is the best tile (a single tile may fall
   * on blank paper or the gutter). With
   * `index`, the viewer is first moved to that file. Returns only
   * { levels: [{ level, score, tiles, w, h }], suggestedNative, threshold,
   * ambiguous } (no ids or URLs); a level above the pyramid's top is listed
   * with score null and note 'above the top level'. Refuses while a run is going.
   */
  async function probe(opts) {
    const o = opts || {};
    const levels = (o.levels || []).map(Number).filter((n) => Number.isInteger(n) && n >= 0);
    if (!levels.length) throw new Error('levels required, e.g. { levels: [12, 13, 14] }');
    S.cfg = Object.assign({}, DEFAULTS, S.cfg || {});
    if (!S.seenIds) S.seenIds = new Map();
    S.stop = false;
    const cb = combo();
    if (!cb) throw new Error('viewer combo not found (is the file viewer open?)');
    const idx = o.index != null ? o.index : cb.GetSelectedIndex();
    await navigateTo(idx, false);
    const fileId = S.fileId;
    if (!fileId) throw new Error('file shown in the viewer not known yet');
    const src = viewerSource();
    if (!src) throw new Error('viewer source not available');
    const out = [];
    for (const level of levels.slice().sort((a, b) => a - b)) {
      if (level > src.maxLevel) { out.push({ level, score: null, w: 0, h: 0, note: 'above the top level' }); continue; }
      const lw = ElarCore.levelSize(src.width, src.maxLevel, level);
      const lh = ElarCore.levelSize(src.height, src.maxLevel, level);
      const g = ElarCore.grid(lw, lh, src.tileSize);
      const y = Math.min(g.rows - 1, Math.floor(lh / 2 / src.tileSize));
      const tiles = [];
      let w = 0, h = 0;
      // The (up to three) tiles of one level are fetched in parallel: one after another took
      // 92 s on the live site in a slow period; the scoring stays sequential.
      const got = await Promise.all(ElarCore.probeColumns(lw, src.tileSize, g.cols)
        .map((x) => fetchTile(tileUrl(fileId, level, x, y, src.tileSize, src.overlap))));
      for (const t of got) {
        const r = await roundTripScore(t.buf);
        tiles.push(Math.round(r.score * 100) / 100);
        if (!w) { w = r.w; h = r.h; }
      }
      out.push({ level, score: Math.max.apply(null, tiles), tiles, w, h });
    }
    return Object.assign({ levels: out }, ElarCore.suggestNative(out, o.threshold));
  }

  const ElarDL = {
    start(opts) {
      if (S.status === 'running') return 'already running';
      if (S.probing) return 'level probe running';
      const held = S.hardStop || savedHardStop();
      if (held && !(opts && opts.ownerCleared)) {
        return 'refused: hard stop (' + held + '); the owner decides first, then start({ ..., ownerCleared: true })';
      }
      if (held) {
        try { if (root.sessionStorage) root.sessionStorage.removeItem('elarHardStop'); } catch (e) { /* storage blocked */ }
        log('hard stop (' + held + ') cleared by the owner');
      }
      S.cfg = Object.assign({}, DEFAULTS, opts || {});
      delete S.cfg.ownerCleared;
      const resume = !!(opts && opts.resume);
      // First file of the whole run, for status().total: kept across resumes.
      if (S.cfg.runStart == null) S.cfg.runStart = resume && S.runStart != null ? S.runStart : S.cfg.start;
      S.runStart = S.cfg.runStart;
      S.done = S.done && resume ? S.done : [];
      S.errors = S.errors && resume ? S.errors : [];
      if (!S.seenIds || !resume) S.seenIds = new Map();   // file id -> index, this run
      S.stop = false; S.stopAfterSave = false; S.stoppedAfterSave = false; S.hardStop = null; S.fatal = null;
      // Keep the id of the file shown when the viewer has not moved since it was learned
      // (measurements and the pilot then need no extra file switch); otherwise forget it.
      const cb0 = combo();
      if (S.fileId && cb0 && S.fileIdx != null && cb0.GetSelectedIndex() === S.fileIdx) S.seenIds.set(S.fileId, S.fileIdx);
      else { S.fileId = null; S.fileIdx = null; }
      S.tileRetriesUsed = 0; S.nonImageFails = 0; S.failedFiles = 0; S.stopReason = null; S.lastNonImage = null; S.slowWaits = 0;
      S.status = 'running'; S.startedAt = Date.now(); S.finishedAt = null;
      S.promise = run().then(
        () => { S.status = S.hardStop ? 'hard-stop' : (S.stop || S.stoppedAfterSave || S.stopReason) ? 'stopped' : 'done'; },
        (e) => { S.status = 'error'; S.fatal = String((e && e.message) || e); },
      ).finally(() => { S.finishedAt = Date.now(); S.page = null; });
      return 'started';
    },
    /**
     * Stop at the next check. Nothing is aborted: a request in flight ends when it
     * completes or at its timeout, then the run stops; a file switch in progress is
     * abandoned (its wait checks the flag at every poll).
     */
    stop() { S.stop = true; return 'stopping'; },
    /** Let the file in progress finish (saved, or failed after its attempts), then stop. */
    stopAfterSave() {
      if (S.status !== 'running') return 'not running';
      S.stopAfterSave = true;
      return 'stopping after the file in progress';
    },
    /**
     * Start the native level probe without awaiting it; poll probeResult().
     * opts: { levels: [..], index?, threshold? }. Refuses while a run is going.
     */
    probeLevels(opts) {
      if (S.status === 'running') return 'refused: a run is going; stop it first';
      if (S.probing) return 'already probing';
      if (S.hardStop || savedHardStop()) return 'refused: hard stop (' + (S.hardStop || savedHardStop()) + '); the owner decides first';
      S.probing = true;
      S.probeResult = { status: 'probing' };
      S.probePromise = probe(opts).then(
        (r) => { S.probeResult = Object.assign({ status: 'done' }, r); },
        (e) => { S.probeResult = { status: 'error', error: String((e && e.message) || e), hardStop: S.hardStop || null }; },
      ).finally(() => { S.probing = false; });
      return 'probing';
    },
    probeResult() { return S.probeResult ? JSON.parse(JSON.stringify(S.probeResult)) : null; },
    status() {
      const last = S.done && S.done[S.done.length - 1];
      return {
        status: S.status, done: S.done ? S.done.length : 0, total: S.total, errors: S.errors ? S.errors.length : 0,
        current: S.current, tiles: S.page ? S.page.tilesDone + '/' + S.page.tilesTotal : null,
        stopAfterSave: !!S.stopAfterSave,
        retries: S.tileRetriesUsed, slowWaits: S.slowWaits || 0, hardStop: S.hardStop || null, fatal: S.fatal || null,
        stopReason: S.stopReason || null,
        nonImage: S.lastNonImage ? Object.assign({}, S.lastNonImage) : null,
        minutes: S.startedAt ? Math.round(((S.finishedAt || Date.now()) - S.startedAt) / 60000) : 0,
        last: last ? { index: last.index, w: last.width, h: last.height, s: last.seconds, nav: last.navSeconds, fetch: last.renderSeconds,
          mb: last.bytes == null ? null : +(last.bytes / 1e6).toFixed(1) } : null,
      };
    },
    /**
     * Per-file results (names, sizes) without any ids or URLs. After a reload
     * cycle the files saved before the reload are restored as short summaries
     * (index, name, width, height, retriedNavigation) without timings.
     */
    results() { return (S.done || []).map((d) => Object.assign({}, d)); },
    /** Files that failed every attempt in this run (kept across reload cycles): [{ index, error }]. */
    errors() { return (S.errors || []).map((e) => Object.assign({}, e)); },
  };

  root.ElarDL = ElarDL;
  root.ElarCore = ElarCore;
})(typeof window !== 'undefined' ? window : globalThis);
