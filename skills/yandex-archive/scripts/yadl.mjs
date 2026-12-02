#!/usr/bin/env node
// yadl: download scans from Yandex Archive. Saves exactly the bytes that the site's own viewer
// loaded (read from Chrome's buffer); makes no requests of its own to images or APIs.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CdpError } from './cdp.mjs';
import { KimiDriver, CdpDriver, launchProfile, cdpUp, DEFAULT_PROFILE } from './drivers.mjs';
import {
  ToolError, parseArchiveUrl, parseRange, scanUrl, imageInfo, EXT, sha256, atomicWrite, exists,
  loadManifest, saveManifest, upsertScan, redactUrl, baseName, scanFiles, classifyRequests, checkBlocking, findViewerOriginal, viewerGrantDone, apiSummary, requestLabel,
} from './lib.mjs';

const DEFAULT_PORT = 9333;
const MIN_DELAY = 3;
const MIN_DELAY_FULL = 8;
// Site UI labels of the viewer's buttons (aria-label values the code must match exactly).
const BTN_1TO1 = 'Масштаб 100% (1:1)'; // "Scale 100% (1:1)"
const BTN_FIT = 'Показать целиком'; // "Show whole" (fit to window)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.error(...a);

const HELP = `yadl: download scans from Yandex Archive (yandex.ru/archive).

Saves the image that the site's own viewer loaded (type=preview, or the original with --full) into
<out>/images/, and the OCR markup (structuredMarkup JSON, if the viewer loaded it) and the OCR text
lines of the page separately into <out>/ocr/ (OCR is navigation only; give a reader the images/ folder only).
The tool makes no requests of its own to images or APIs: it reads responses from Chrome's buffer.

Usage:
  node yadl.mjs download <case or scan URL> -r <range> -o <dir> [options]
  node yadl.mjs status                 check the Kimi bridge / the separate profile
  node yadl.mjs launch                 (--via profile) start the separate Chrome so you can sign in

Browser modes (--via):
  kimi     (default) your main Chrome through the Kimi WebBridge extension and the daemon at
           127.0.0.1:10086 (the daemon is started the standard way if it is not running; set
           KIMI_WEBBRIDGE_BIN if it is installed elsewhere). The Yandex sign-in already present in your
           main Chrome is used. The tool opens its own tab in its own tab group and closes it at the end.
  profile  a separate Chrome with its own profile (default: ${DEFAULT_PROFILE}),
           CDP port --port (${DEFAULT_PORT}); sign in to Yandex once in that window (command: launch).

download options:
  -r, --range    95 | 95-97 | 95,97,100-101   scan numbers (if omitted, the number from the URL)
  -o, --out      output directory (created)
  --delay        pause between scans, s (default 5, at least ${MIN_DELAY}; with --full 8)
  --max          at most N scans per run (default 50; with --full 20)
  --overwrite    replace scans already downloaded (otherwise they are skipped)
  --no-ocr       do not save the OCR text and markup (by default they go to <out>/ocr/)
  --full         full resolution: click the viewer's own "1:1" button (site label: "${BTN_1TO1}") and save
                 the viewer's own response (type=original); then restore the "fit" view. Defaults:
                 --delay 8 (at least 8), --max 20. If the response did not arrive in full or is not 200,
                 the scan is skipped and listed in full_failed, with no retry. The signed URL is not saved.
  --timeout      wait for loading, s (default 60)
  --profile-dir  user-data dir of the separate profile (--via profile, launch, status);
                 env YANDEX_ARCHIVE_PROFILE_DIR; Chrome binary: env CHROME_BIN
  --port         CDP port of the separate profile (default ${DEFAULT_PORT})
  -h, --help     this help

Hard stop, no retries: HTTP 401/403/429 from Yandex, captcha, a login requirement, a message about
restricted access, an unexpected redirect, no image. Never bypass a captcha or a restriction. The tool never
presses the viewer's "mark as viewed" (eye) button; it changes the zoom only with --full.

Exit codes: 0 success; 1 stop (reason in stderr and in the JSON "stopped"); 2 argument error.`;

function makeDriver(o) {
  return o.via === 'profile' ? new CdpDriver({ port: o.port }) : new KimiDriver();
}

/** Open scan page, wait until the viewer loaded preview (+ markup) of this node, return captured data. */
async function captureScan(drv, url, o) {
  await drv.goto(url);
  const t0 = Date.now();
  let st = null; let picked = null;
  while (Date.now() - t0 < o.timeout * 1000) {
    const reqs = await drv.requests();
    checkBlocking(reqs); // 401/403/429 or captcha: throws
    try { st = await drv.state(); } catch { st = null; } // the page context may be unavailable during navigation
    if (st) {
      if (st.captcha) throw new ToolError('stop: captcha at ' + redactUrl(st.url), 'captcha');
      if (st.restricted) throw new ToolError('stop: the page reports restricted access', 'blocked');
      if (/passport\.yandex/.test(st.url)) throw new ToolError('stop: the site requires sign-in (redirect to passport)', 'login');
      if (st.ready === 'complete' && st.loginLink) throw new ToolError('stop: not signed in to Yandex in this browser', 'login');
      if (st.ready === 'complete' && st.nodeId && st.url.replace(/\/$/, '') === url) {
        picked = classifyRequests(reqs, st.nodeId);
        if (picked.preview && (picked.markup || Date.now() - t0 > 20000)) break;
      }
    }
    await sleep(800);
  }
  if (!st || st.url.replace(/\/$/, '') !== url) throw new ToolError('stop: the scan page did not open or was redirected: ' + redactUrl(st?.url || ''), 'redirect');
  if (!st.nodeId) throw new ToolError('stop: no scan data on the page (__NEXT_DATA__.currentNode)', 'unexpected');
  if (!picked?.preview) throw new ToolError('stop: the viewer did not load the scan image within ' + o.timeout + ' s', 'no_image');
  const image = await drv.body(picked.preview.id);
  const info = imageInfo(image);
  let markup = null;
  if (picked.markup) {
    markup = await drv.body(picked.markup.id);
    JSON.parse(markup.toString('utf8')); // must be valid JSON
  }
  const text = st.textBlocks ? Buffer.from(st.textBlocks.join('\n') + '\n', 'utf8') : null;
  const res = { nodeId: st.nodeId, title: st.title, image, info, source: picked.preview, kind: 'preview', markup, text };
  if (o.full) {
    const full = await captureViewerOriginal(drv, st.nodeId, o);
    res.fullError = full.error || null;
    if (full.diag) log('  diagnostics (/archive/api, no parameters): ' + full.diag.join('; '));
    if (full.image) Object.assign(res, { image: full.image, info: full.info, source: full.req, kind: 'original', preview: { width: info.width, height: info.height, sha256: sha256(image) } });
  }
  return res;
}

/** Click the viewer's own «1:1» button and take the bytes of the viewer's own type=original response. */
async function clickViewerButton(drv, label) {
  return drv.evaluate(`(() => { const b = document.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(label)}) + ']');
    if (!b || b.disabled) return false; b.click(); return true; })()`);
}

async function captureViewerOriginal(drv, nodeId, o) {
  // Wait until the viewer itself completes its own image grant (without it "1:1" merely stretches the preview).
  const g0 = Date.now(); let reqs = [];
  while (Date.now() - g0 < 30000) {
    reqs = await drv.requests(); checkBlocking(reqs);
    if (viewerGrantDone(reqs)) break;
    await sleep(700);
  }
  if (!viewerGrantDone(reqs)) return { error: 'the viewer did not finish preparing the full image', diag: apiSummary(reqs) };
  await sleep(2500);
  if (!(await clickViewerButton(drv, BTN_1TO1))) return { error: 'button "' + BTN_1TO1 + '" not found' };
  try {
    const t0 = Date.now(); let r = null;
    while (Date.now() - t0 < o.timeout * 1000) {
      const reqs = await drv.requests();
      checkBlocking(reqs); // 401/403/429 or captcha: stops the whole run
      r = findViewerOriginal(reqs, nodeId);
      if (r && (r.done || r.failed)) break;
      await sleep(800);
    }
    if (!r) return { error: 'the viewer did not request the full image', diag: apiSummary(await drv.requests()) };
    if (!r.done || r.failed) return { error: 'the viewer response did not arrive in full' };
    if (r.status !== 200) return { error: 'viewer response HTTP ' + r.status };
    const image = await drv.body(r.id);
    const info = imageInfo(image);
    return { image, info, req: r };
  } finally {
    await clickViewerButton(drv, BTN_FIT).catch(() => {}); // restore the "fit" view
  }
}

async function cmdDownload(o, url) {
  const { caseId, scan: urlScan } = parseArchiveUrl(url);
  const scans = o.range ? parseRange(o.range) : (urlScan ? [urlScan] : null);
  if (!scans) throw new ToolError('give --range or a URL with a scan number', 'args');
  if (scans.length > o.max) throw new ToolError(`${scans.length} scans requested, per-run limit is --max ${o.max}`, 'args');
  const outDir = path.resolve(o.out);
  await fs.mkdir(outDir, { recursive: true });
  const mfPath = path.join(outDir, 'manifest.json');
  const manifest = await loadManifest(mfPath);
  const done = []; const skipped = []; const fullFailed = []; let stopped = null; let closed = null;
  const drv = makeDriver(o);
  let opened = false; let first = true;
  try {
    for (const n of scans) {
      const known = manifest.scans.find((e) => e.case_id === caseId && e.scan === n);
      if (!o.overwrite && known && (await exists(path.join(outDir, known.files.image))) && (!o.full || known.image?.kind === 'original')) { skipped.push(n); continue; }
      if (!opened) { await drv.open(); opened = true; }
      if (!first) await sleep(o.delay * 1000);
      first = false;
      const surl = scanUrl(caseId, n);
      log(`scan ${n}: ${surl}`);
      const c = await captureScan(drv, surl, o);
      if (o.full && c.kind !== 'original') {
        fullFailed.push({ scan: n, reason: c.fullError });
        log(`  SKIPPED (full image): ${c.fullError}; no retry`);
        continue;
      }
      const base = baseName(caseId, n);
      const replace = o.overwrite || (o.full && known && known.image?.kind !== 'original');
      const files = scanFiles(base, EXT[c.info.format], { markup: !!c.markup, text: !!c.text, ocr: !o['no-ocr'] });
      const put = async (rel, data) => {
        const p = path.join(outDir, rel);
        await fs.mkdir(path.dirname(p), { recursive: true });
        await atomicWrite(p, data, { overwrite: replace });
      };
      await put(files.image, c.image);
      if (files.markup_json) await put(files.markup_json, c.markup);
      if (files.ocr_txt) await put(files.ocr_txt, c.text);
      const entry = {
        case_id: caseId, scan: n, url: surl, node_id: c.nodeId, page_title: c.title,
        downloaded_at: new Date().toISOString(), via: drv.name,
        files,
        image: { format: c.info.format, width: c.info.width, height: c.info.height, bytes: c.image.length,
                 sha256: sha256(c.image), kind: c.kind, viewer_request: requestLabel(c.source.url),
                 ...(c.preview ? { preview: c.preview } : {}) },
        sha256: { image: sha256(c.image), markup_json: files.markup_json ? sha256(c.markup) : null, ocr_txt: files.ocr_txt ? sha256(c.text) : null },
      };
      upsertScan(manifest, entry);
      await saveManifest(mfPath, manifest);
      done.push({ scan: n, file: files.image, width: c.info.width, height: c.info.height, sha256: entry.image.sha256 });
      log(`  saved ${files.image} ${c.info.width}×${c.info.height}${files.markup_json ? ' + ocr/structuredMarkup' : ''}${files.ocr_txt ? ' + ocr/ocr.txt' : ''}`);
    }
  } catch (e) {
    stopped = e.message;
    throw e;
  } finally {
    if (opened) closed = await drv.close();
    console.log(JSON.stringify({ ok: !stopped, stopped, out: outDir, manifest: mfPath, mode: o.full ? 'full' : 'preview', downloaded: done, skipped, full_failed: fullFailed,
      tabs_closed: closed ? (closed.closed ?? true) : opened ? 0 : null }, null, 2));
  }
}

async function cmdStatus(o) {
  const out = {};
  const k = new KimiDriver();
  const st = await k.status();
  out.kimi = st ? { daemon: true, extension_connected: !!st.extension_connected, version: st.version } : { daemon: false };
  out.profile = { chrome_running: await cdpUp(o.port), port: o.port, dir: o.profileDir };
  console.log(JSON.stringify(out, null, 2));
}

async function main(argv) {
  const { values: v, positionals: pos } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' }, range: { type: 'string', short: 'r' }, out: { type: 'string', short: 'o' },
      delay: { type: 'string' }, max: { type: 'string' }, overwrite: { type: 'boolean' }, full: { type: 'boolean' }, 'no-ocr': { type: 'boolean' },
      via: { type: 'string', default: 'kimi' }, timeout: { type: 'string', default: '60' },
      port: { type: 'string', default: String(DEFAULT_PORT) }, 'profile-dir': { type: 'string', default: DEFAULT_PROFILE },
    },
  });
  if (v.help || !pos.length) { console.log(HELP); return 0; }
  const o = { ...v, profileDir: v['profile-dir'], port: Number(v.port), timeout: Number(v.timeout),
    delay: Number(v.delay ?? (v.full ? MIN_DELAY_FULL : 5)), max: Number(v.max ?? (v.full ? 20 : 50)) };
  if (!['kimi', 'profile'].includes(o.via)) throw new ToolError('--via: kimi or profile', 'args');
  if (!(o.delay >= MIN_DELAY)) throw new ToolError(`--delay must be at least ${MIN_DELAY} s`, 'args');
  if (o.full && !(o.delay >= MIN_DELAY_FULL)) throw new ToolError(`with --full, --delay must be at least ${MIN_DELAY_FULL} s`, 'args');
  if (!(Number.isInteger(o.max) && o.max >= 1)) throw new ToolError('--max must be an integer >= 1', 'args');
  if (!(o.timeout >= 10)) throw new ToolError('--timeout must be at least 10 s', 'args');
  const [cmd, arg] = pos;
  if (cmd === 'download') {
    if (!arg) throw new ToolError('a case or scan URL is required', 'args');
    if (!o.out) throw new ToolError('--out is required', 'args');
    await cmdDownload(o, arg);
  } else if (cmd === 'status') await cmdStatus(o);
  else if (cmd === 'launch') {
    const started = await launchProfile(o.port, o.profileDir);
    log(started ? `Started the separate Chrome. Profile: ${o.profileDir}. Sign in to Yandex in this window once.`
      : `The separate Chrome is already running on port ${o.port}.`);
  } else throw new ToolError('unknown command: ' + cmd, 'args');
  return 0;
}

main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
  const code = e instanceof ToolError ? e.code : e instanceof CdpError ? 'cdp' : 'unexpected';
  log(`STOP [${code}]: ${e.message}`);
  process.exit(['args', 'bad_url', 'bad_range'].includes(code) ? 2 : 1);
});
