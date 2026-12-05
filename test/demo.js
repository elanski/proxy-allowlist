/*
 * Финальная демонстрация на живом прокси:
 *  - поднимаем локальный HTTP-прокси (127.0.0.1:8899), который логирует CONNECT;
 *  - настраиваем расширение через его же поп-ап (как руками);
 *  - www.iana.org (в списке) открывается ЧЕРЕЗ прокси — видно в логе прокси;
 *  - example.org (не в списке) открывается НАПРЯМУЮ — в логе прокси его нет;
 *  - делаем скриншот поп-апа в его настоящей ширине 396px.
 *
 * Запуск: node test/demo.js [url-в-списке] [url-вне-списка]
 */
const { spawn } = require('node:child_process');
const net = require('node:net');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.CHROME_PATH || 'D:/port/Chrome/Chrome/Chrome.exe';
const EXT = path.join(__dirname, '..');
const PORT = 9229;
const PROXY_PORT = 8899;
const PROFILE = path.join(os.tmpdir(), 'pa-demo-profile');
const IN_LIST = process.argv[2] || 'www.iana.org';
const OUT_LIST = process.argv[3] || 'example.org';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const proxyLog = [];

function startProxy() {
  const server = http.createServer((req, res) => {
    proxyLog.push('HTTP ' + req.headers.host + ' ' + req.url);
    res.writeHead(502); res.end('only CONNECT');
  });
  server.on('connect', (req, clientSocket, head) => {
    proxyLog.push('CONNECT ' + req.url);
    const [host, port] = String(req.url).split(':');
    const upstream = net.connect(Number(port) || 443, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => { try { clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch (e) {} });
    clientSocket.on('error', () => { try { upstream.destroy(); } catch (e) {} });
  });
  return new Promise((res) => server.listen(PROXY_PORT, '127.0.0.1', () => res(server)));
}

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
    if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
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
  console.log('прокси слушает 127.0.0.1:' + PROXY_PORT);
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + PORT,
    '--enable-unsafe-extension-debugging',
    '--user-data-dir=' + PROFILE, '--no-first-run', '--no-sandbox',
    '--window-size=396,700', 'about:blank'
  ], { stdio: 'ignore' });

  const results = [];
  const check = (n, ok, d) => { results.push({ n, ok }); console.log((ok ? '  ok   ' : '  FAIL ') + n + (d ? '  [' + d + ']' : '')); };

  try {
    await waitFor(() => json(`http://127.0.0.1:${PORT}/json/version`), 30000, 'devtools');
    const ver = await json(`http://127.0.0.1:${PORT}/json/version`);
    const browser = await CDP.open(ver.webSocketDebuggerUrl);
    const { id: extId } = await browser.send('Extensions.loadUnpacked', { path: EXT });
    browser.close();
    console.log('extension id:', extId);

    const popup = await json(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('chrome-extension://' + extId + '/popup.html')}`, 'PUT');
    const cdp = await CDP.open(popup.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await sleep800();
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 396, height: 620, deviceScaleFactor: 2, mobile: false });
    await sleep(500);

    await cdp.eval(`(() => {
      chrome.storage.local.clear();
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('scheme', 'http'); set('host', '127.0.0.1'); set('port', '${PROXY_PORT}');
      set('sites', '${IN_LIST}\\napi.${IN_LIST}');
      const en = document.getElementById('enabled'); en.checked = true; en.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('save').click(); return 1;
    })()`);
    await sleep(1800);

    const statusText = await cdp.eval(`document.getElementById('statusLine').textContent`);
    check('поп-ап показывает активный статус', /→\s*PROXY|→\s*HTTP|127\.0\.0\.1/.test(String(statusText)), String(statusText));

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

    const inRes = await probe('https://' + IN_LIST);
    const logAfterIn = proxyLog.slice();
    check('сайт из списка открылся', !inRes.href.startsWith('chrome-error://') && inRes.len > 0, inRes.href + ' / ' + inRes.title);
    check('трафик сайта из списка реально прошёл через прокси',
      logAfterIn.some((l) => l.includes(IN_LIST)), logAfterIn.join(' | ') || 'лог пуст');

    const outRes = await probe('https://' + OUT_LIST);
    const logAfterOut = proxyLog.slice();
    check('сайт вне списка открылся', !outRes.href.startsWith('chrome-error://') && outRes.len > 0, outRes.href + ' / ' + outRes.title);
    check('трафик сайта вне списка НЕ шёл через прокси',
      !logAfterOut.some((l) => l.includes(OUT_LIST)), 'лог прокси: ' + logAfterOut.join(' | '));

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shotPath = path.join(__dirname, 'popup-active.png');
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
    console.log('  screenshot: ' + shotPath);
    console.log('\nлог прокси:\n  ' + proxyLog.join('\n  '));
    cdp.close();
  } finally {
    chrome.kill();
    proxy.close();
  }
  const bad = results.filter((r) => !r.ok).length;
  console.log(bad ? `\n${bad} из ${results.length} провалено` : `\nвсе ${results.length} проверок прошли`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });

function sleep800() { return sleep(800); }
