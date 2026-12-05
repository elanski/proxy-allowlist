/*
 * Проверка режима «Всё»: реальный локальный прокси + живой Chrome.
 * Ожидание: ЛЮБОЙ сайт (в списке и вне списка) идёт через прокси и открывается.
 *
 * Запуск: node test/global-live.js
 */
const { spawn } = require('node:child_process');
const net = require('node:net');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.CHROME_PATH || 'D:/port/Chrome/Chrome/Chrome.exe';
const EXT = path.join(__dirname, '..');
const PORT = 9237;
const PROXY_PORT = 8901;
const PROFILE = path.join(os.tmpdir(), 'pa-global-test');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];

function startProxy() {
  const s = http.createServer((req, res) => { log.push('HTTP ' + req.headers.host); res.writeHead(502); res.end('connect only'); });
  s.on('connect', (req, clientSocket, head) => {
    log.push('CONNECT ' + req.url);
    const [host, port] = String(req.url).split(':');
    const up = net.connect(Number(port) || 443, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(clientSocket); clientSocket.pipe(up);
    });
    up.on('error', () => { try { clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch (e) {} });
    clientSocket.on('error', () => { try { up.destroy(); } catch (e) {} });
  });
  return new Promise((res) => s.listen(PROXY_PORT, '127.0.0.1', () => res(s)));
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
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
      } else if (m.method) c.events.push(m);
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
  const proxy = await startProxy();
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + PORT,
    '--enable-unsafe-extension-debugging', '--user-data-dir=' + PROFILE,
    '--no-first-run', '--no-sandbox', '--disable-gpu', 'about:blank'
  ], { stdio: 'ignore' });

  const results = [];
  const check = (n, ok, d) => { results.push({ n, ok }); console.log((ok ? '  ok   ' : '  FAIL ') + n + (d ? '  [' + d + ']' : '')); };
  let cdp = null;

  try {
    await waitFor(() => json(`http://127.0.0.1:${PORT}/json/version`), 30000, 'devtools');
    const ver = await json(`http://127.0.0.1:${PORT}/json/version`);
    const browser = await CDP.open(ver.webSocketDebuggerUrl);
    const { id: extId } = await browser.send('Extensions.loadUnpacked', { path: EXT });
    browser.close();

    const page = await json(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('chrome-extension://' + extId + '/popup.html')}`, 'PUT');
    cdp = await CDP.open(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await sleep(1200);

    await cdp.eval(`(() => {
      chrome.storage.local.clear();
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('scheme', 'http'); set('host', '127.0.0.1'); set('port', '${PROXY_PORT}');
      set('sites', 'www.iana.org');
      const en = document.getElementById('enabled'); en.checked = true; en.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('.segment[data-mode="global"]').click();
      return 1;
    })()`);
    await sleep(2000);

    const settings = JSON.parse(await cdp.eval(`chrome.proxy.settings.get({incognito:false}).then(s => JSON.stringify(s.value))`));
    const pac = (settings.pacScript || {}).data || '';
    check('режим «Всё»: PAC установлен', settings.mode === 'pac_script' && /PROXY 127\.0\.0\.1:8901/.test(pac), settings.mode);
    const st = await cdp.eval(`chrome.runtime.sendMessage({type:'status'}).then(s => JSON.stringify(s))`);
    check('расширение реально управляет прокси-настройками',
      /"control":"controlled_by_this_extension"/.test(String(st)) && /"version":"\d+\.\d+\.\d+"/.test(String(st)),
      String(st).slice(0, 160));

    // имитируем устаревший PAC (как от старой версии расширения) — попап должен это поймать
    await cdp.eval(`chrome.proxy.settings.set({value:{mode:'pac_script',pacScript:{data:'function FindProxyForURL(u,h){return "DIRECT";}',mandatory:true}},scope:'regular'})`);
    await sleep(600);
    const staleWarn = await cdp.eval(`appliedMismatch({enabled:true, mode:'global'})`);
    check('попап распознаёт устаревший/чужой PAC', /устаревший|чужой/.test(String(staleWarn)), String(staleWarn).slice(0, 90));

    await cdp.eval(`document.getElementById('save').click()`);
    await sleep(1500);
    const restored = JSON.parse(await cdp.eval(`chrome.proxy.settings.get({incognito:false}).then(s => JSON.stringify(s.value))`));
    check('повторное применение возвращает правильный PAC',
      restored.mode === 'pac_script' && !/SITE_PATTERNS/.test((restored.pacScript || {}).data || ''),
      restored.mode);

    // кнопка «Проверить прокси» — реальный запрос через прокси
    const beforeTest = log.length;
    await cdp.eval(`document.getElementById('proxyTest').click()`);
    await sleep(5000);
    const testMsg = await cdp.eval(`document.getElementById('msg').textContent`);
    const viaLog = log.slice(beforeTest);
    check('проверка реально идёт через прокси (видно в логе прокси)',
      viaLog.some((l) => /ipinfo\.io|ipwho\.is/.test(l)), viaLog.join(' | ') || 'лог пуст');
    check('кнопка проверки гоняет трафик через прокси и сравнивает с прямым',
      /Через прокси|совпадает/.test(String(testMsg)) && (String(testMsg).match(/\d+\.\d+\.\d+\.\d+/g) || []).length >= 1,
      String(testMsg).slice(0, 140));
    check('проверка показывает страну выхода',
      /\([A-Z]{2}\)/.test(String(testMsg)), String(testMsg).slice(0, 120));

    // переключение режима при выключенном прокси должно включать его само
    await cdp.eval(`(() => { const en = document.getElementById('enabled'); en.checked = false; en.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
    await sleep(700);
    await cdp.eval(`document.querySelector('.segment[data-mode="allowlist"]').click()`);
    await sleep(900);
    await cdp.eval(`document.querySelector('.segment[data-mode="global"]').click()`);
    await sleep(1600);
    const enabledNow = await cdp.eval(`document.getElementById('enabled').checked`);
    const settingsAfter = JSON.parse(await cdp.eval(`chrome.proxy.settings.get({incognito:false}).then(s => JSON.stringify(s.value))`));
    check('выбор режима сам включает прокси', enabledNow === true && settingsAfter.mode === 'pac_script', 'enabled=' + enabledNow + ' mode=' + settingsAfter.mode);

    const probe = async (url) => {
      const t = await json(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, 'PUT');
      const c = await CDP.open(t.webSocketDebuggerUrl);
      await c.send('Runtime.enable');
      await sleep(7000);
      const info = JSON.parse(await c.eval(`JSON.stringify({ href: location.href, title: document.title, len: (document.body ? document.body.innerText : '').length })`));
      c.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`);
      return info;
    };

    const before = log.length;
    const listed = await probe('https://www.iana.org');
    const other = await probe('https://example.org');
    const seen = log.slice(before);

    check('сайт из списка открылся в режиме «Всё»', !listed.href.startsWith('chrome-error://') && listed.len > 0, listed.href);
    check('сайт вне списка открылся в режиме «Всё»', !other.href.startsWith('chrome-error://') && other.len > 0, other.href);
    check('через прокси прошли ОБА сайта', seen.some((l) => l.includes('www.iana.org')) && seen.some((l) => l.includes('example.org')),
      seen.join(' | ') || 'лог пуст');

    console.log('\nлог прокси:\n  ' + seen.join('\n  '));
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    proxy.close();
    await sleep(300);
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} из ${results.length} провалено` : `\nвсе ${results.length} проверок прошли`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
