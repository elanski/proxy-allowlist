/*
 * Проверки новых возможностей v2: манифест, страница настроек, правила по хостам,
 * пропуск повторного применения PAC (хэш), диагностика.
 *
 * Запуск: node test/features.js
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.CHROME_PATH || 'D:/port/Chrome/Chrome/Chrome.exe';
const EXT = path.join(__dirname, '..');
const PORT = 9241;
const PROFILE = path.join(os.tmpdir(), 'pa-features');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('ws error')), { once: true });
    });
    const c = new CDP(ws);
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && c.pending.has(m.id)) {
        const { resolve, reject } = c.pending.get(m.id);
        c.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    });
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

const json = async (u, m = 'GET') => { const r = await fetch(u, { method: m }); const t = await r.text(); try { return JSON.parse(t); } catch (e) { return t; } };
async function waitFor(fn, ms, label) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(300); }
  throw new Error('timeout ' + label + (last ? ': ' + last.message : ''));
}

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + PORT,
    '--enable-unsafe-extension-debugging', '--user-data-dir=' + PROFILE,
    '--no-first-run', '--no-sandbox', '--disable-gpu', 'about:blank'
  ], { stdio: 'ignore' });

  const results = [];
  const check = (n, ok, d) => { results.push({ n, ok }); console.log((ok ? '  ok   ' : '  FAIL ') + n + (d ? '  [' + d + ']' : '')); };
  let pop = null;

  try {
    await waitFor(() => json(`http://127.0.0.1:${PORT}/json/version`), 30000, 'devtools');
    const ver = await json(`http://127.0.0.1:${PORT}/json/version`);
    const browser = await CDP.open(ver.webSocketDebuggerUrl);
    const { id: extId } = await browser.send('Extensions.loadUnpacked', { path: EXT });
    browser.close();

    const page = await json(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('chrome-extension://' + extId + '/popup.html')}`, 'PUT');
    pop = await CDP.open(page.webSocketDebuggerUrl);
    await pop.send('Runtime.enable');
    await sleep(1200);

    const manifest = JSON.parse(await pop.eval(`JSON.stringify(chrome.runtime.getManifest())`));
    check('манифест: права для меню, вкладок и прокси',
      ['proxy', 'storage', 'contextMenus', 'tabs', 'webRequest'].every((p) => manifest.permissions.includes(p)),
      manifest.permissions.join(', '));
    const cmds = Object.keys(manifest.commands || {});
    const withKeys = cmds.filter((c) => manifest.commands[c].suggested_key);
    check('команды объявлены, но не больше 4 с клавишами',
      cmds.length === 5 && withKeys.length <= 4,
      cmds.join(', ') + ' | с клавишами: ' + withKeys.length);
    check('страница настроек объявлена', !!(manifest.options_ui && manifest.options_ui.page === 'options.html'));

    // базовая настройка
    await pop.eval(`(() => {
      chrome.storage.local.clear();
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('scheme', 'socks5'); set('host', '127.0.0.1'); set('port', '9'); set('sites', 'www.iana.org');
      const en = document.getElementById('enabled'); en.checked = true; en.dispatchEvent(new Event('change', { bubbles: true }));
      return 1;
    })()`);
    await sleep(1600);

    // правила по хостам через сообщение (это же делает контекстное меню)
    await pop.eval(`chrome.runtime.sendMessage({ type: 'set-override', host: 'override.test', action: 'proxy' })`);
    await sleep(1200);
    let pac = await pop.eval(`chrome.proxy.settings.get({incognito:false}).then(s => (s.value.pacScript || {}).data || '')`);
    check('правило «через прокси» попадает в PAC', String(pac).includes('"override.test":"proxy"'), String(pac).slice(0, 90));

    await pop.eval(`chrome.runtime.sendMessage({ type: 'set-override', host: 'override.test', action: null })`);
    await sleep(1200);
    pac = await pop.eval(`chrome.proxy.settings.get({incognito:false}).then(s => (s.value.pacScript || {}).data || '')`);
    check('правило снимается', !String(pac).includes('override.test'));

    // повторное применение того же конфига не переставляет PAC
    const first = await pop.eval(`applyConfig(collect(), { force: false }).then(r => JSON.stringify(r))`);
    const second = await pop.eval(`applyConfig(collect(), { force: false }).then(r => JSON.stringify(r))`);
    const r2 = JSON.parse(second);
    check('повторное применение пропускается по хэшу',
      r2.reason === 'unchanged' && r2.skipped === true && !!r2.hash,
      'второй вызов: ' + r2.reason + ', хэш ' + (r2.hash || '').slice(0, 8));

    // диагностика в попапе
    const diagRows = await pop.eval(`document.querySelectorAll('#diagList dt').length`);
    check('в попапе есть диагностика', diagRows >= 5, 'строк: ' + diagRows);

    // страница настроек
    const optPage = await json(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('chrome-extension://' + extId + '/options.html')}`, 'PUT');
    const opt = await CDP.open(optPage.webSocketDebuggerUrl);
    await opt.send('Runtime.enable');
    await sleep(1500);
    const optState = JSON.parse(await opt.eval(`JSON.stringify({
      title: document.querySelector('h1') ? document.querySelector('h1').textContent : '',
      hasSites: !!document.getElementById('sitesText'),
      hasRules: !!document.getElementById('ruleList'),
      diagRows: document.querySelectorAll('#diagList dt').length,
      status: (document.getElementById('optStatus') || {}).textContent || '',
      listed: (document.getElementById('siteList') || {}).children.length || 0
    })`));
    check('страница настроек рендерится',
      optState.title === 'Proxy Allowlist' && optState.hasSites && optState.hasRules && optState.diagRows >= 4,
      JSON.stringify(optState).slice(0, 160));
    check('список сайтов показан в настройках', optState.listed >= 1, 'строк: ' + optState.listed);
    opt.close();
  } finally {
    if (pop) pop.close();
    chrome.kill();
    await sleep(400);
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} из ${results.length} провалено` : `\nвсе ${results.length} проверок прошли`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
