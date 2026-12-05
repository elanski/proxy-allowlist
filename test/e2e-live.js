/*
 * E2E-проверка в живом Chrome: поп-ап заполняется как руками пользователем,
 * PAC реально встаёт в chrome.proxy, сайт из списка уходит на прокси,
 * сайт вне списка идёт напрямую, выключение снимает прокси.
 *
 * Прокси намеренно указывает на закрытый порт 127.0.0.1:9:
 *  - сайт из списка обязан УПАСТЬ (значит трафик реально ушёл в прокси),
 *  - сайт не из списка обязан ЗАГРУЗИТЬСЯ (значит идёт напрямую).
 *
 * Запуск: node test/e2e.js
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.CHROME_PATH || 'D:/port/Chrome/Chrome/Chrome.exe';
const EXT = path.join(__dirname, '..').replace(/\\/g, '/');
const PORT = 9223;
const PROFILE = path.join(os.tmpdir(), 'pa-e2e-profile');
const ALLOWED = 'https://www.iana.org';
const DIRECT_SITE = 'https://example.org';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('ws error ' + url)), { once: true });
    });
    const cdp = new CDP(ws);
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && cdp.pending.has(msg.id)) {
        const { resolve, reject } = cdp.pending.get(msg.id);
        cdp.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        cdp.events.push(msg);
      }
    });
    return cdp;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); }
      }, 30000);
    });
  }
  async eval(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

async function httpJson(url, method = 'GET') {
  const r = await fetch(url, { method });
  const t = await r.text();
  try { return JSON.parse(t); } catch (e) { return t; }
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(300);
  }
  throw new Error('timeout waiting for ' + label + (last ? ' (' + last.message + ')' : ''));
}

async function main() {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new',
    '--remote-debugging-port=' + PORT,
    '--enable-unsafe-extension-debugging',
    '--user-data-dir=' + PROFILE,
    '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--disable-gpu',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok, detail });
    console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  [' + detail + ']' : ''));
  };
  let popupCdp = null;

  try {
    await waitFor(() => httpJson(`http://127.0.0.1:${PORT}/json/version`), 30000, 'chrome devtools');

    // Chrome 157 больше не грузит расширения флагом --load-extension,
    // официальный путь — CDP Extensions.loadUnpacked (флаг --enable-unsafe-extension-debugging).
    const ver = await httpJson(`http://127.0.0.1:${PORT}/json/version`);
    const browser = await CDP.open(ver.webSocketDebuggerUrl);
    const loaded = await browser.send('Extensions.loadUnpacked', { path: EXT });
    const extId = loaded.id;
    browser.close();
    check('расширение установлено из папки (loadUnpacked)', !!extId, 'id=' + extId);

    const sw = await waitFor(async () => {
      const list = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
      return list.find((t) => t.type === 'service_worker' && t.url.includes(extId));
    }, 20000, 'extension service worker');
    check('service worker расширения запустился', !!sw, sw.url);

    const page = await httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('chrome-extension://' + extId + '/popup.html')}`, 'PUT');
    popupCdp = await CDP.open(page.webSocketDebuggerUrl);
    await popupCdp.send('Page.enable');
    await popupCdp.send('Runtime.enable');
    await sleep(1200);

    const domReady = await popupCdp.eval(`JSON.stringify({ title: document.querySelector('.brand-title').textContent.trim(), api: typeof chrome.storage })`);
    const domInfo = JSON.parse(domReady);
    check('popup отрисован, API доступны', domInfo.title === 'Proxy Allowlist' && domInfo.api === 'object', domReady);

    await popupCdp.eval(`(() => {
      chrome.storage.local.clear();
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('scheme', 'http'); set('host', '127.0.0.1'); set('port', '9');
      set('sites', 'https://www.iana.org/some/page\\nexample.net');
      document.getElementById('enabled').checked = true;
      document.getElementById('enabled').dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('save').click();
      return 'clicked';
    })()`);
    await sleep(1500);

    const msgText = await popupCdp.eval(`document.getElementById('msg').textContent`);
    check('поп-ап сообщил об успешном применении', /Готово|Применено/.test(String(msgText)), String(msgText).slice(0, 120));

    const settings = JSON.parse(await popupCdp.eval(
      `chrome.proxy.settings.get({incognito:false}).then(s => JSON.stringify(s.value))`
    ));
    const pac = (settings.pacScript && settings.pacScript.data) || '';
    check('chrome.proxy переключён в pac_script', settings.mode === 'pac_script', 'mode=' + settings.mode);
    check('PAC mandatory:true (нет утечки напрямую при сбое PAC)', settings.pacScript && settings.pacScript.mandatory === true);
    check('в PAC адрес прокси + только сайты из списка',
      pac.includes('PROXY 127.0.0.1:9') && pac.includes('www.iana.org') && pac.includes('example.net'));

    const badge = await popupCdp.eval(`chrome.action.getBadgeText({})`);
    check('на иконке счётчик сайтов = 2', String(badge) === '2', 'badge=' + JSON.stringify(badge));

    const probe = async (url) => {
      const t = await httpJson(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, 'PUT');
      const cdp = await CDP.open(t.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await sleep(7000);
      const info = JSON.parse(await cdp.eval(
        `JSON.stringify({ href: location.href, title: document.title, text: (document.body ? document.body.innerText : '').slice(0, 150) })`
      ));
      cdp.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`);
      return info;
    };

    const proxied = await probe(ALLOWED);
    const direct = await probe(DIRECT_SITE);

    const proxiedFailed = proxied.href.startsWith('chrome-error://') || /ERR_PROXY|ERR_TUNNEL|ERR_CONNECTION|ERR_FAILED/.test(proxied.text);
    check('сайт из списка ушёл в прокси (упал на мёртвом порту)', proxiedFailed,
      (proxied.href + ' | ' + proxied.text).replace(/\s+/g, ' ').slice(0, 110));

    const directOk = !direct.href.startsWith('chrome-error://') && direct.text.length > 0;
    check('сайт вне списка открылся напрямую', directOk,
      (direct.href + ' | ' + direct.title).replace(/\s+/g, ' ').slice(0, 110));

    await popupCdp.eval(`(() => {
      const el = document.getElementById('enabled');
      el.checked = false;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return 1;
    })()`);
    await sleep(1500);
    const after = JSON.parse(await popupCdp.eval(
      `chrome.proxy.settings.get({incognito:false}).then(s => JSON.stringify(s.value))`
    ));
    check('выключение снимает PAC (mode=system)', after.mode === 'system', 'mode=' + after.mode);

    const shot = await popupCdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const shotPath = path.join(__dirname, 'popup-screenshot.png');
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
    console.log('  screenshot: ' + shotPath);
  } finally {
    if (popupCdp) popupCdp.close();
    chrome.kill();
    await sleep(400);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? `\n${failed.length} из ${results.length} провалено` : `\nвсе ${results.length} проверок прошли`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('FATAL', e); process.exit(2); });
