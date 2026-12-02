// Two ways to drive the browser. Both only observe the page's own requests and read response bodies
// from Chrome's buffer (Network.getResponseBody); neither makes its own requests to images or APIs.
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listTargets, newTarget, closeTarget, Session } from './cdp.mjs';
import { ToolError } from './lib.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Site UI strings the page-state probe must match (the site is Russian-language).
export const UI_LOGIN = 'Войти'; // text of the sign-in link/button ("Log in")
export const UI_RESTRICTED = 'доступ ограничен|слишком много запросов|Нам очень жаль'; // "access restricted | too many requests | we are very sorry"
// Our own label for the browser tab group opened through the bridge (not a site string).
const TAB_GROUP_TITLE = 'Archive scan download';

export const STATE_JS = `(() => {
  const t = document.body ? document.body.innerText : '';
  const loginLink = [...document.querySelectorAll('a, button')].some(a =>
    (a.textContent || '').trim() === ${JSON.stringify(UI_LOGIN)} || /passport\\.yandex\\.[a-z]+\\/auth/.test(a.href || ''));
  const captcha = /showcaptcha|captcha/i.test(location.href) || !!document.querySelector('form[action*="captcha"], .CheckboxCaptcha, .AdvancedCaptcha');
  const n = window.__NEXT_DATA__?.props?.pageProps?.currentNode;
  return { url: location.href, ready: document.readyState, title: document.title, loginLink, captcha, textLen: t.length,
           restricted: /${UI_RESTRICTED}/i.test(t),
           nodeId: n && typeof n.id === 'string' ? n.id : null,
           textBlocks: n && Array.isArray(n.textBlocks) ? n.textBlocks.map(b => typeof b.text === 'string' ? b.text : '') : null };
})()`;

// ------------------------------------------------------------------ Kimi WebBridge (the user's main Chrome)

export class KimiDriver {
  constructor({ daemon = 'http://127.0.0.1:10086', session = 'yandex-archive-download', bin = process.env.KIMI_WEBBRIDGE_BIN } = {}) {
    this.bin = bin || path.join(os.homedir(), '.kimi-webbridge', 'bin', 'kimi-webbridge');
    this.daemon = daemon; this.session = session; this.name = 'kimi';
  }
  async cmd(action, args = {}, { allowFail = false } = {}) {
    let r;
    try {
      r = await fetch(this.daemon + '/command', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, args, session: this.session }),
        signal: AbortSignal.timeout(90000),
      });
    } catch (e) { throw new ToolError('Kimi WebBridge daemon unavailable: ' + (e.cause?.code || e.name), 'bridge'); }
    const env = await r.json().catch(() => null);
    if (!env) throw new ToolError('Kimi WebBridge daemon returned non-JSON', 'bridge');
    if (!env.ok) {
      if (allowFail) return null;
      throw new ToolError(`WebBridge ${action}: ${env.error?.message || 'error'}`, 'bridge');
    }
    return env.data || {};
  }
  async status() {
    try { const r = await fetch(this.daemon + '/status', { signal: AbortSignal.timeout(5000) }); return await r.json(); } catch { return null; }
  }
  async ensure() {
    let st = await this.status();
    if (!st) {
      // Start the daemon the standard way (idempotent), as the WebBridge guide prescribes.
      const bin = this.bin;
      const res = spawnSync(bin, ['start'], { encoding: 'utf8', timeout: 20000 });
      if (res.error) throw new ToolError('Kimi WebBridge daemon not installed: ' + bin + ' (set KIMI_WEBBRIDGE_BIN to its path)', 'bridge');
      await sleep(2000); st = await this.status();
    }
    for (let i = 0; i < 30 && st && !st.extension_connected; i++) { await sleep(2000); st = await this.status(); }
    if (!st?.running) throw new ToolError('Kimi WebBridge daemon did not start', 'bridge');
    if (!st.extension_connected) throw new ToolError('the Kimi WebBridge extension is not connected to the daemon (is Chrome open and the extension enabled?)', 'bridge');
    return st;
  }
  async open() {
    await this.ensure();
    // Own tab in its own group; a light start page (navigating to about:blank with a new tab hangs the bridge).
    await this.cmd('navigate', { url: 'https://yandex.ru/archive/', newTab: true, group_title: TAB_GROUP_TITLE });
  }
  async evaluate(code) {
    const d = await this.cmd('evaluate', { code });
    return d.type === 'undefined' ? undefined : d.value;
  }
  async state() { return JSON.parse(await this.evaluate(`JSON.stringify(${STATE_JS})`)); }
  async goto(url) {
    await this.cmd('network', { cmd: 'start' });
    await this.evaluate(`(() => { setTimeout(() => location.assign(${JSON.stringify(url)}), 50); return 1; })()`);
    await sleep(1500);
  }
  async requests() {
    const d = await this.cmd('network', { cmd: 'list' });
    return (d.requests || []).map((r) => ({ id: r.requestId, url: r.url, method: r.method, status: r.status, mime: r.mimeType, done: !!r.completed }));
  }
  async body(id) {
    const d = await this.cmd('cdp', { method: 'Network.getResponseBody', params: { requestId: id } });
    const r = d.result || d;
    if (typeof r.body !== 'string') throw new ToolError('Chrome did not return the response body ' + id, 'body');
    return r.base64Encoded ? Buffer.from(r.body, 'base64') : Buffer.from(r.body, 'utf8');
  }
  async close() {
    try { await this.cmd('network', { cmd: 'stop' }, { allowFail: true }); } catch {}
    try { return await this.cmd('close_session', {}, { allowFail: true }); } catch { return null; }
  }
}

// ------------------------------------------------------------------ separate Chrome profile (CDP)

/** Chrome executable: CHROME_BIN env var, else the usual location for this OS. */
export function chromePath() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  if (process.platform === 'darwin') return path.join('/Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome');
  if (process.platform === 'win32') return path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe');
  return 'google-chrome';
}

/** Default user-data dir of the separate profile (override with --profile-dir or YANDEX_ARCHIVE_PROFILE_DIR). */
export function defaultProfileDir() {
  if (process.env.YANDEX_ARCHIVE_PROFILE_DIR) return process.env.YANDEX_ARCHIVE_PROFILE_DIR;
  const name = 'yandex-archive-profile';
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', name);
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), name);
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), name);
}
export const DEFAULT_PROFILE = defaultProfileDir();

export async function cdpUp(port) {
  try { const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) }); return r.ok; } catch { return false; }
}

export async function launchProfile(port, profile) {
  if (await cdpUp(port)) return false;
  mkdirSync(profile, { recursive: true });
  const child = spawn(chromePath(), [
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, `--remote-allow-origins=http://127.0.0.1:${port}`,
    '--no-first-run', '--no-default-browser-check', 'https://yandex.ru/archive/',
  ], { detached: true, stdio: 'ignore' });
  child.unref();
  for (let i = 0; i < 20 && !(await cdpUp(port)); i++) await sleep(500);
  if (!(await cdpUp(port))) throw new ToolError('Chrome did not open the CDP port', 'launch');
  return true;
}

export class CdpDriver {
  constructor({ port = 9333 } = {}) { this.port = port; this.name = 'profile'; this.reqs = new Map(); }
  async open() {
    if (!(await cdpUp(this.port))) throw new ToolError(`separate Chrome is not running (node yadl.mjs launch)`, 'no_browser');
    this.t = await newTarget(this.port, 'about:blank');
    this.s = await new Session(this.t.webSocketDebuggerUrl).open();
    await this.s.send('Network.enable', { maxTotalBufferSize: 400e6, maxResourceBufferSize: 150e6 });
    await this.s.send('Page.enable');
    this.s.on('Network.requestWillBeSent', (p) => this.reqs.set(p.requestId, { id: p.requestId, url: p.request.url, method: p.request.method, done: false }));
    this.s.on('Network.responseReceived', (p) => { const r = this.reqs.get(p.requestId); if (r) Object.assign(r, { status: p.response.status, mime: p.response.mimeType }); });
    this.s.on('Network.loadingFinished', (p) => { const r = this.reqs.get(p.requestId); if (r) r.done = true; });
    this.s.on('Network.loadingFailed', (p) => { const r = this.reqs.get(p.requestId); if (r) { r.done = true; r.failed = true; } });
  }
  async evaluate(code) { return this.s.evaluate(code, true); }
  async state() { return this.s.evaluate(STATE_JS, false); }
  async goto(url) { this.reqs.clear(); await this.s.send('Page.navigate', { url }); await sleep(1500); }
  async requests() { return [...this.reqs.values()]; }
  async body(id) {
    const b = await this.s.send('Network.getResponseBody', { requestId: id });
    return b.base64Encoded ? Buffer.from(b.body, 'base64') : Buffer.from(b.body, 'utf8');
  }
  async close() { try { this.s?.close(); } finally { if (this.t) await closeTarget(this.port, this.t.id); } }
}
