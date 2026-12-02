// Offline helpers: URL parsing, image size parsing, atomic writes, manifest, request classification. No dependencies.
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export class ToolError extends Error {
  constructor(message, code = 'error') { super(message); this.code = code; }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parse https://yandex.ru/archive/catalog/<uuid>[/<scan>] → {caseId, scan|null}. */
export function parseArchiveUrl(value) {
  let u;
  try { u = new URL(value); } catch { throw new ToolError('invalid URL: ' + value, 'bad_url'); }
  if (u.protocol !== 'https:' || !['yandex.ru', 'www.yandex.ru'].includes(u.hostname)) {
    throw new ToolError('an https URL on yandex.ru is required', 'bad_url');
  }
  const m = u.pathname.match(/^\/archive\/catalog\/([^/]+)(?:\/(\d+))?\/?$/);
  if (!m || !UUID_RE.test(m[1])) throw new ToolError('expected path /archive/catalog/<case-id>[/<scan-number>]', 'bad_url');
  return { caseId: m[1].toLowerCase(), scan: m[2] ? Number(m[2]) : null };
}

export function scanUrl(caseId, scan) {
  return `https://yandex.ru/archive/catalog/${caseId}/${scan}`;
}

/** Parse "95", "95-97", "95,97,100-101" into sorted unique integers. */
export function parseRange(spec) {
  const out = new Set();
  for (const part of String(spec).split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new ToolError('invalid scan range: ' + part, 'bad_range');
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a) throw new ToolError('invalid scan range: ' + part, 'bad_range');
    for (let i = a; i <= b; i++) out.add(i);
  }
  if (!out.size) throw new ToolError('empty scan range', 'bad_range');
  return [...out].sort((x, y) => x - y);
}

/** Image dimensions for JPEG / PNG / WebP / GIF bytes. Returns {format, width, height}. */
export function imageInfo(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') {
    return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 10 && buf.toString('latin1', 0, 3) === 'GIF') {
    return { format: 'gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (buf.length >= 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = buf.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return { format: 'webp', width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (chunk === 'VP8 ') return { format: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { format: 'webp', width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) return { format: 'jpeg', ...jpegSize(buf) };
  throw new ToolError('unknown image format', 'bad_image');
}

export function jpegSize(buf) {
  const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let p = 2;
  while (p + 1 < buf.length) {
    if (buf[p] !== 0xff) throw new ToolError('corrupt JPEG structure', 'bad_image');
    while (p < buf.length && buf[p] === 0xff) p++;
    if (p >= buf.length) break;
    const marker = buf[p++];
    if (marker === 0x01 || marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (p + 2 > buf.length) throw new ToolError('truncated JPEG', 'bad_image');
    const len = buf.readUInt16BE(p);
    if (len < 2 || p + len > buf.length) throw new ToolError('invalid JPEG segment length', 'bad_image');
    if (SOF.has(marker)) {
      const height = buf.readUInt16BE(p + 3); const width = buf.readUInt16BE(p + 5);
      if (!width || !height) throw new ToolError('zero JPEG dimensions', 'bad_image');
      return { width, height };
    }
    if (marker === 0xda) break;
    p += len;
  }
  throw new ToolError('no SOF segment with dimensions in JPEG', 'bad_image');
}

export const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' };

export function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }

/** Write via temp file + fsync + rename. With overwrite=false, fails if target exists. */
export async function atomicWrite(file, data, { overwrite = false } = {}) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await fs.open(tmp, 'wx');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally { await fh.close(); }
  try {
    if (overwrite) await fs.rename(tmp, file);
    else { await fs.link(tmp, file); await fs.unlink(tmp); }
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    if (e.code === 'EEXIST') throw new ToolError('file already exists: ' + file, 'exists');
    throw e;
  }
}

export async function exists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}

export async function loadManifest(file) {
  if (!(await exists(file))) return { version: 1, tool: 'yandex-archive-download', scans: [] };
  let v;
  try { v = JSON.parse(await fs.readFile(file, 'utf8')); } catch { throw new ToolError('corrupt manifest: ' + file, 'manifest'); }
  if (!v || !Array.isArray(v.scans)) throw new ToolError('invalid manifest: ' + file, 'manifest');
  return v;
}

export async function saveManifest(file, manifest) {
  manifest.scans.sort((a, b) => (a.case_id + String(a.scan).padStart(6, '0')).localeCompare(b.case_id + String(b.scan).padStart(6, '0')));
  await atomicWrite(file, JSON.stringify(manifest, null, 2) + '\n', { overwrite: true });
}

export function upsertScan(manifest, entry) {
  manifest.scans = manifest.scans.filter((s) => !(s.case_id === entry.case_id && s.scan === entry.scan));
  manifest.scans.push(entry);
}

/** Mask every query value except a small allow-list, so logs never contain signatures, expiry values or tokens. */
export function redactUrl(u) {
  try {
    const x = new URL(u);
    for (const k of [...x.searchParams.keys()]) {
      if (!['id', 'type', 'z', 'x', 'y', 'zoom', 'level', 'col', 'row'].includes(k)) x.searchParams.set(k, '…');
    }
    return x.toString();
  } catch { return '<url>'; }
}

export function baseName(caseId, scan) {
  return `${caseId.slice(0, 8)}-scan-${String(scan).padStart(4, '0')}`;
}

export const IMAGES_DIR = 'images';
export const OCR_DIR = 'ocr';

/**
 * Paths (relative to the --out dir) of one scan's files. Images and OCR/markup live in separate
 * sibling subfolders, so the images folder can be handed to a reader without any OCR.
 * ocr=false (--no-ocr) → OCR text and markup are not saved at all.
 */
export function scanFiles(base, ext, { markup = false, text = false, ocr = true } = {}) {
  return {
    image: `${IMAGES_DIR}/${base}.${ext}`,
    markup_json: ocr && markup ? `${OCR_DIR}/${base}.structuredMarkup.json` : null,
    ocr_txt: ocr && text ? `${OCR_DIR}/${base}.ocr.txt` : null,
  };
}

function apiParts(u) {
  try { const x = new URL(u); return { host: x.hostname, path: x.pathname, q: x.searchParams }; } catch { return null; }
}

/**
 * From requests the page itself made, pick this node's viewer image (type=preview) and its
 * structuredMarkup. type=original (signed) is never selected.
 */
export function classifyRequests(reqs, nodeId) {
  let preview = null; let markup = null;
  for (const r of reqs) {
    if (!r.done || r.failed || r.status !== 200) continue;
    const p = apiParts(r.url);
    if (!p || !/(^|\.)yandex\.ru$/.test(p.host) || p.q.get('id') !== nodeId) continue;
    if (p.path === '/archive/api/image' && p.q.get('type') === 'preview') preview = r;
    else if (p.path === '/archive/api/structuredMarkup') markup = r;
  }
  return { preview, markup };
}

/** Throw on any sign of blocking among the page's own requests: 401/403/429 from the archive, captcha. */
export function checkBlocking(reqs) {
  for (const r of reqs) {
    const p = apiParts(r.url);
    if (!p) continue;
    if (/showcaptcha/i.test(p.path)) throw new ToolError('stop: captcha (' + redactUrl(r.url) + ')', 'captcha');
    if (/(^|\.)yandex\.ru$/.test(p.host) && p.path.startsWith('/archive') && [401, 403, 429].includes(r.status)) {
      throw new ToolError(`stop: HTTP ${r.status} on ${redactUrl(r.url)}`, 'blocked');
    }
  }
}

/**
 * The viewer's own type=original response for this node (latest one), regardless of status, so the
 * caller can tell "complete 200" from "failed / not 200". Never used to make a request.
 */
export function findViewerOriginal(reqs, nodeId) {
  let hit = null;
  for (const r of reqs) {
    const p = apiParts(r.url);
    if (!p || !/(^|\.)yandex\.ru$/.test(p.host) || p.path !== '/archive/api/image') continue;
    if (p.q.get('id') === nodeId && p.q.get('type') === 'original') hit = r;
  }
  return hit;
}

/** Has the viewer's own image-grant call completed with 200? (observed only; never called by the tool) */
export function viewerGrantDone(reqs) {
  return reqs.some((r) => { const p = apiParts(r.url); return p && p.path === '/archive/api/image-grant' && r.done && r.status === 200; });
}

/** Short masked summary of /archive/api requests for diagnostics (no query values except id/type). */
export function apiSummary(reqs) {
  return reqs.filter((r) => (apiParts(r.url)?.path || '').startsWith('/archive/api'))
    .map((r) => { const p = apiParts(r.url); return `${r.method || ''} ${p.path}${p.q.get('type') ? ' type=' + p.q.get('type') : ''} ${r.status ?? '-'}${r.done ? '' : ' (not finished)'}`; });
}

/** Request label for the manifest: scheme+host+path with only id/type kept (signature params dropped entirely). */
export function requestLabel(u) {
  try {
    const x = new URL(u); const k = new URLSearchParams();
    for (const n of ['id', 'type']) if (x.searchParams.has(n)) k.set(n, x.searchParams.get(n));
    return `${x.origin}${x.pathname}${[...k].length ? '?' + k : ''}`;
  } catch { return '<url>'; }
}
