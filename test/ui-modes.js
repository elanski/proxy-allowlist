/*
 * Живой тест интерфейса: режимы работы, тема, загрузка списка из файла, скриншоты.
 * Прокси — мёртвый порт 127.0.0.1:9, поэтому:
 *   blocklist: сайт из списка должен ЗАГРУЗИТЬСЯ (идёт напрямую),
 *              сайт вне списка должен УПАСТЬ (идёт в прокси).
 *
 * Запуск: node test/ui-modes.js
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.CHROME_PATH || 'D:/port/Chrome/Chrome/Chrome.exe';
const EXT = path.join(__dirname, '..');
const PORT = 9231;
const PROFILE = path.join(os.tmpdir(), 'pa-ui-modes');
const LISTED = 'https://www.iana.org';
const NOT_LISTED = 'https://example.org';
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

  // файл со списком для проверки импорта
  const listFile = path.join(os.tmpdir(), 'pa-import-list.txt');
  fs.writeFileSync(listFile, [
    '# список от провайдера',
    'iana.org',
    '*.example.net',
    'https://sub.example.org/some/page?a=1',
    'www.iana.org',
    '',
    'duplicate.example.net'
  ].join('\n'), 'utf8');

  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + PORT,
    '--enable-unsafe-extension-debugging',
    '--window-size=360,780', '--user-data-dir=' + PROFILE,
    '--no-first-run', '--no-sandbox', '--disable-gpu', 'about:blank'
  ], { stdio: 'ignore' });

  const results = [];
  const check = (n, ok, d) => { results.push({ n, ok }); console.log((ok ? '  ok   ' : '  FAIL ') + n + (d ? '  [' + d + ']' : '')); };
  let cdp = null;

  const shot = async (name) => {
    const s = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(__dirname, name), Buffer.from(s.data, 'base64'));
  };

  try {
    await waitFor(() => json(`http://127.0.0.1:${PORT}/json/version`), 30000, 'devtools');
    const ver = await json(`http://127.0.0.1:${PORT}/json/version`);
    const browser = await CDP.open(ver.webSocketDebuggerUrl);
    const { id: extId } = await browser.send('Extensions.loadUnpacked', { path: EXT });
    browser.close();

    const page = await json(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('chrome-extension://' + extId + '/popup.html')}`, 'PUT');
    cdp = await CDP.open(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    await sleep(1200);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 660, deviceScaleFactor: 2, mobile: false });
    await sleep(400);

    for (let i = 0; i < 3; i++) {
      const th = await cdp.eval(`document.documentElement.dataset.theme`);
      if (th === 'dark') break;
      await cdp.eval(`document.getElementById('themeBtn').click()`);
      await sleep(200);
    }

    await cdp.eval(`(() => {
      chrome.storage.local.clear();
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('scheme', 'socks5'); set('host', '127.0.0.1'); set('port', '9');
      set('sites', 'www.iana.org');
      const en = document.getElementById('enabled'); en.checked = true; en.dispatchEvent(new Event('change', { bubbles: true }));
      return 1;
    })()`);
    await sleep(1500);

    const segs = JSON.parse(await cdp.eval(`JSON.stringify([...document.querySelectorAll('.segment')].map(b => ({m: b.dataset.mode, t: b.textContent.trim(), active: b.classList.contains('is-active')})))`));
    check('три режима в интерфейсе', segs.length === 3 && segs[0].active, segs.map((s) => s.t).join(' | '));

    const modeNote = await cdp.eval(`document.getElementById('modeNote').textContent`);
    check('описание режима показано', /только сайты из списка/i.test(String(modeNote)), String(modeNote).slice(0, 70));

    let settings = JSON.parse(await cdp.eval(`chrome.proxy.settings.get({incognito:false}).then(s => JSON.stringify(s.value))`));
    let pac = (settings.pacScript || {}).data || '';
    check('allowlist: PAC содержит MODE=allowlist', /var MODE = "allowlist"/.test(pac), settings.mode);

    const stText = await cdp.eval(`document.getElementById('statusText').textContent`);
    const stEndpoint = await cdp.eval(`document.getElementById('statusEndpoint').textContent`);
    check('статус разбит на текст и endpoint', /1 сайт/.test(String(stText)) && /socks5:\/\/127\.0\.0\.1:9/.test(String(stEndpoint)),
      stText + ' | ' + stEndpoint);

    // ---- профили прокси
    await cdp.eval(`document.getElementById('profileSave').click()`);
    await sleep(350);
    const nameRowVisible = await cdp.eval(`!document.getElementById('profileAction').hidden`);
    await cdp.eval(`(() => { const n = document.getElementById('profileName'); n.value = 'Тест А'; document.getElementById('profileOk').click(); return 1; })()`);
    await sleep(600);

    const readProfiles = async () => JSON.parse(await cdp.eval(
      `chrome.storage.local.get(['profiles','proxyProfileId']).then(o => JSON.stringify({ list: o.profiles || [], active: o.proxyProfileId || '' }))`
    ));

    let prof = await readProfiles();
    check('профиль сохраняется и становится активным',
      nameRowVisible && prof.list.length === 1 && prof.list[0].name === 'Тест А' && prof.active === prof.list[0].id,
      'list=' + prof.list.length + ' active=' + prof.active.slice(0, 8));

    const optText = await cdp.eval(`[...document.getElementById('profileSelect').options].filter(o => o.value).map(o => o.textContent)`);
    check('в селекте показано только имя, без дублирования адреса',
      optText.length === 1 && optText[0] === 'Тест А',
      optText.join(' | '));

    const idA = prof.list[0].id;

    // меняем порт -> профиль помечается изменённым, повторное сохранение обновляет его
    await cdp.eval(`(() => { const el = document.getElementById('port'); el.value = '1080'; el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await sleep(250);
    const dirty = await cdp.eval(`document.getElementById('profileSelect').classList.contains('is-dirty')`);
    await cdp.eval(`document.getElementById('profileSave').click()`);
    await sleep(600);
    prof = await readProfiles();
    check('изменения полей обновляют выбранный профиль',
      dirty === true && prof.list.length === 1 && prof.list[0].port === '1080' &&
        !(await cdp.eval(`document.getElementById('profileSelect').classList.contains('is-dirty')`)),
      'dirty=' + dirty + ' port=' + prof.list[0].port);

    // снимаем выбор и создаём второй профиль
    await cdp.eval(`(() => { const s = document.getElementById('profileSelect'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
    await sleep(300);
    await cdp.eval(`(() => { const el = document.getElementById('host'); el.value = '127.0.0.2'; el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await sleep(250);
    await cdp.eval(`document.getElementById('profileSave').click()`);
    await sleep(350);
    await cdp.eval(`(() => { const n = document.getElementById('profileName'); n.value = 'Тест Б'; document.getElementById('profileOk').click(); return 1; })()`);
    await sleep(600);
    prof = await readProfiles();
    check('второй профиль добавляется в список',
      prof.list.length === 2 && prof.list.some((p) => p.name === 'Тест Б'),
      prof.list.map((p) => p.name + '@' + p.host + ':' + p.port).join(', '));
    await shot('ui-dark-profiles.png');

    // переименование активного профиля
    await cdp.eval(`document.getElementById('profileRename').click()`);
    await sleep(300);
    await cdp.eval(`(() => { const n = document.getElementById('profileName'); n.value = 'Домашний'; document.getElementById('profileOk').click(); return 1; })()`);
    await sleep(600);
    prof = await readProfiles();
    const renamed = await cdp.eval(`[...document.getElementById('profileSelect').options].map(o => o.textContent)`);
    check('профиль переименовывается',
      prof.list.some((p) => p.name === 'Домашний') && renamed.includes('Домашний'),
      renamed.join(' | '));

    // переключение на первый профиль возвращает его параметры и перестраивает PAC
    await cdp.eval(`(() => { const s = document.getElementById('profileSelect'); s.value = '${idA}'; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
    await sleep(1400);
    const hostNow = await cdp.eval(`document.getElementById('host').value`);
    const portNow = await cdp.eval(`document.getElementById('port').value`);
    const pacNow = await cdp.eval(`chrome.proxy.settings.get({incognito:false}).then(s => s.value.pacScript ? s.value.pacScript.data : '')`);
    check('выбор профиля подставляет его параметры и перестраивает PAC',
      hostNow === '127.0.0.1' && portNow === '1080' && String(pacNow).includes('SOCKS5 127.0.0.1:1080'),
      hostNow + ':' + portNow);

    // удаление с подтверждением
    await cdp.eval(`document.getElementById('profileDelete').click()`);
    await sleep(300);
    const confirmText = await cdp.eval(`document.getElementById('profileConfirmText').textContent`);
    await cdp.eval(`document.getElementById('profileOk').click()`);
    await sleep(600);
    prof = await readProfiles();
    check('удаление профиля требует подтверждения',
      /Удалить профиль/.test(String(confirmText)) && prof.list.length === 1 && !prof.active,
      'confirm="' + String(confirmText).slice(0, 40) + '" left=' + prof.list.length);

    await shot('ui-dark-profiles.png');

    // ---- импорт списка из файла
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#fileInput' });
    await cdp.send('DOM.setFileInputFiles', { nodeId, files: [listFile.replace(/\\/g, '/')] });
    await sleep(1200);

    const sitesValue = await cdp.eval(`document.getElementById('sites').value`);
    const importMsg = await cdp.eval(`document.getElementById('msg').textContent`);
    const imported = String(sitesValue).split('\n').map((s) => s.trim()).filter(Boolean);
    check('импорт из файла добавил новые домены и не задублировал существующий',
      imported.length === 5 && imported.includes('iana.org') && imported.includes('sub.example.org') &&
        imported.includes('*.example.net') && imported.filter((s) => s === 'www.iana.org').length === 1,
      imported.join(', '));
    check('сообщение об импорте показано', /добавлено 4/.test(String(importMsg)) && /уже было/.test(String(importMsg)), String(importMsg).slice(0, 90));

    // ---- тема: переключение на светлую и сохранение
    for (let i = 0; i < 4; i++) {
      const th = await cdp.eval(`document.documentElement.dataset.theme`);
      if (th === 'light') break;
      await cdp.eval(`document.getElementById('themeBtn').click()`);
      await sleep(250);
    }
    const themeAttr = await cdp.eval(`document.documentElement.dataset.theme`);
    const bg = await cdp.eval(`getComputedStyle(document.body).backgroundColor`);
    const storedTheme = await cdp.eval(`chrome.storage.local.get('theme').then(o => o.theme)`);
    check('светлая тема включается кнопкой и запоминается',
      themeAttr === 'light' && bg === 'rgb(244, 246, 248)' && storedTheme === 'light', themeAttr + ' | ' + bg + ' | storage=' + storedTheme);
    await shot('ui-light.png');

    for (let i = 0; i < 4; i++) {
      const th = await cdp.eval(`document.documentElement.dataset.theme`);
      if (th === 'dark') break;
      await cdp.eval(`document.getElementById('themeBtn').click()`);
      await sleep(250);
    }
    await shot('ui-dark-allowlist.png');

    // ---- режим «Кроме списка»
    await cdp.eval(`document.querySelector('.segment[data-mode="blocklist"]').click()`);
    await sleep(1600);
    settings = JSON.parse(await cdp.eval(`chrome.proxy.settings.get({incognito:false}).then(s => JSON.stringify(s.value))`));
    pac = (settings.pacScript || {}).data || '';
    check('blocklist: PAC перестроен', /var MODE = "blocklist"/.test(pac));
    const sitesTitle = await cdp.eval(`document.getElementById('sitesTitle').textContent`);
    check('список переименован в «Исключения»', /Исключения/.test(String(sitesTitle)), String(sitesTitle));

    const probe = async (url) => {
      const t = await json(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, 'PUT');
      const c = await CDP.open(t.webSocketDebuggerUrl);
      await c.send('Runtime.enable');
      await sleep(6000);
      const info = JSON.parse(await c.eval(`JSON.stringify({ href: location.href, title: document.title, len: (document.body ? document.body.innerText : '').length })`));
      c.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`);
      return info;
    };

    const listed = await probe(LISTED);
    const other = await probe(NOT_LISTED);
    check('blocklist: сайт-исключение идёт напрямую и открывается',
      !listed.href.startsWith('chrome-error://') && listed.len > 0, listed.href);
    check('blocklist: остальное идёт через прокси и падает на мёртвом порту',
      other.href.startsWith('chrome-error://'), other.href);

    // ---- режим «Всё»
    await cdp.eval(`document.querySelector('.segment[data-mode="global"]').click()`);
    await sleep(1500);
    settings = JSON.parse(await cdp.eval(`chrome.proxy.settings.get({incognito:false}).then(s => JSON.stringify(s.value))`));
    pac = (settings.pacScript || {}).data || '';
    const sitesHidden = await cdp.eval(`document.getElementById('sitesCard').hidden`);
    const badge = await cdp.eval(`chrome.action.getBadgeText({})`);
    check('global: PAC без списка сайтов', !/SITE_PATTERNS/.test(pac) && /PROXY|SOCKS/.test(pac));
    check('global: карточка списка скрыта, бейдж ALL', sitesHidden === true && String(badge) === 'ALL', 'badge=' + badge);
    await shot('ui-dark-global.png');

    // ---- ошибка валидации
    await cdp.eval(`document.querySelector('.segment[data-mode="allowlist"]').click()`);
    await sleep(1200);
    await cdp.eval(`(() => { const t = document.getElementById('sites'); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('save').click(); return 1; })()`);
    await sleep(700);
    const errText = await cdp.eval(`document.getElementById('msg').textContent`);
    check('пустой список ловится с понятной ошибкой', /Список сайтов пуст/i.test(String(errText)), String(errText).slice(0, 80));

    console.log('  screenshots: ui-dark-allowlist.png, ui-dark-global.png, ui-light.png');
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    await sleep(400);
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} из ${results.length} провалено` : `\nвсе ${results.length} проверок прошли`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
