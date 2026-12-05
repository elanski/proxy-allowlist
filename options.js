const $ = (id) => document.getElementById(id);
const MY_VERSION = chrome.runtime.getManifest().version;

const MODE_UI = {
  allowlist: 'Через прокси только сайты из списка, остальное — напрямую',
  blocklist: 'Через прокси всё, кроме сайтов из списка',
  global: 'Весь трафик через прокси, список не используется'
};
const THEMES = ['auto', 'dark', 'light'];
const state = { mode: 'allowlist', theme: 'auto', profiles: [], profileId: '', backupId: '', overrides: [] };
let actionMode = '';
let searchQuery = '';

/* ---------- helpers ---------- */

function siteWord(n) {
  const a = Math.abs(n) % 100, b = a % 10;
  const w = (a > 10 && a < 20) ? 'сайтов' : b === 1 ? 'сайт' : (b >= 2 && b <= 4) ? 'сайта' : 'сайтов';
  return n + ' ' + w;
}

function showMsg(text, kind) {
  const el = $('msg');
  el.textContent = text || '';
  el.className = 'msg' + (text ? ' is-visible' : '') + (kind ? ' is-' + kind : '');
}

function resolveTheme(m) {
  if (m === 'light' || m === 'dark') return m;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}
function applyTheme() {
  document.documentElement.dataset.theme = resolveTheme(state.theme);
  $('themeBtn').dataset.mode = state.theme;
}

/* ---------- proxy fields ---------- */

function proxyFields() {
  return {
    scheme: $('scheme').value,
    host: $('host').value.trim(),
    port: $('port').value.trim(),
    username: $('user').value.trim(),
    password: $('pass').value
  };
}
function fillProxyFields(p) {
  $('scheme').value = p.scheme || 'socks5';
  $('host').value = p.host || '';
  $('port').value = p.port || '';
  $('user').value = p.username || '';
  $('pass').value = p.password || '';
}

/* ---------- профили ---------- */

function renderProfiles() {
  const sel = $('profileSelect');
  sel.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = state.profiles.length ? '— не выбран —' : 'нет сохранённых';
  sel.appendChild(none);
  state.profiles.forEach((p) => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name + (p.host ? ' — ' + p.host + ':' + p.port : '');
    sel.appendChild(o);
  });
  sel.value = state.profileId || '';
  $('profileDelete').disabled = !state.profileId;
  $('profileRename').disabled = !state.profileId;

  const b = $('backupSelect');
  b.textContent = '';
  const bn = document.createElement('option');
  bn.value = '';
  bn.textContent = '— нет —';
  b.appendChild(bn);
  state.profiles.forEach((p) => {
    if (p.id === state.profileId) return;
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    b.appendChild(o);
  });
  b.value = state.backupId || '';
}

function persistProfiles() {
  return chrome.storage.local.set({ profiles: state.profiles, proxyProfileId: state.profileId, backupProfileId: state.backupId });
}

function openAction(mode, text) {
  actionMode = mode;
  $('profileAction').hidden = false;
  const isName = mode === 'name' || mode === 'rename';
  $('profileName').hidden = !isName;
  $('profileConfirmText').hidden = isName;
  $('profileOk').textContent = mode === 'confirm' ? 'Удалить' : 'Ок';
  $('profileOk').classList.toggle('is-danger', mode === 'confirm');
  if (isName) {
    const p = state.profiles.find((x) => x.id === state.profileId);
    $('profileName').value = mode === 'rename' && p ? p.name : (proxyFields().host ? proxyFields().host + ':' + proxyFields().port : 'Новый прокси');
    setTimeout(() => $('profileName').focus(), 30);
  } else {
    $('profileConfirmText').textContent = text || '';
  }
}
function closeAction() { actionMode = ''; $('profileAction').hidden = true; }

async function commitAction() {
  if (actionMode === 'name') {
    const f = proxyFields();
    const name = $('profileName').value.trim() || (f.host ? f.host + ':' + f.port : 'Новый прокси');
    const p = Object.assign({ id: crypto.randomUUID ? crypto.randomUUID() : 'p' + Date.now() }, { name: name }, f);
    state.profiles.push(p);
    state.profileId = p.id;
    await persistProfiles();
    closeAction();
    renderProfiles();
    showMsg('Профиль «' + name + '» сохранён', 'ok');
  } else if (actionMode === 'rename') {
    const p = state.profiles.find((x) => x.id === state.profileId);
    const name = $('profileName').value.trim();
    if (p && name) { p.name = name; await persistProfiles(); renderProfiles(); showMsg('Профиль переименован', 'ok'); }
    closeAction();
  } else if (actionMode === 'confirm') {
    state.profiles = state.profiles.filter((x) => x.id !== state.profileId);
    if (state.backupId === state.profileId) state.backupId = '';
    state.profileId = '';
    await persistProfiles();
    closeAction();
    renderProfiles();
    showMsg('Профиль удалён', 'ok');
  }
}

/* ---------- конфиг ---------- */

function collect() {
  const backupP = state.profiles.find((x) => x.id === state.backupId);
  return {
    enabled: $('enabled').checked,
    mode: state.mode,
    theme: state.theme,
    proxy: proxyFields(),
    backup: backupP ? { scheme: backupP.scheme, host: backupP.host, port: backupP.port, username: backupP.username, password: backupP.password } : null,
    sites: normalizeSites($('sitesText').value),
    overrides: state.overrides.slice(),
    fallbackDirect: $('fallback').checked
  };
}

function paintStatus(cfg) {
  const check = validateSetup(cfg);
  if (!cfg.enabled) { $('optStatus').textContent = 'выключено · трафик напрямую'; return; }
  if (!check.ok) { $('optStatus').textContent = 'не настроено · ' + check.errors[0]; return; }
  const ep = buildTarget(cfg);
  const n = cfg.sites.length;
  $('optStatus').textContent = (cfg.mode === 'global' ? 'весь трафик' : siteWord(n)) + ' → ' + ep;
}

async function save(opts) {
  const cfg = collect();
  const check = validateSetup(cfg);
  if (cfg.enabled && !check.ok) { showMsg(check.errors.join(' · '), 'err'); paintStatus(cfg); return; }
  await chrome.storage.local.set(cfg);
  const res = await applyConfig(cfg, { force: !!(opts && opts.force) });
  try { await chrome.runtime.sendMessage({ type: 'apply' }); } catch (e) { /* ok */ }
  paintStatus(cfg);
  refreshDiag();
  if (res.reason === 'invalid' || res.reason === 'error') showMsg('Ошибка: ' + (res.error || 'не применено'), 'err');
  else if (res.reason === 'unchanged') showMsg('Уже применено', 'ok');
  else showMsg('Сохранено и применено', 'ok');
}

/* ---------- список сайтов ---------- */

function currentSites() { return normalizeSites($('sitesText').value); }

function renderSites() {
  const all = currentSites();
  const list = $('siteList');
  list.textContent = '';
  const filtered = searchQuery ? all.filter((s) => s.indexOf(searchQuery.toLowerCase()) !== -1) : all;
  $('count').textContent = String(all.length);
  $('searchCount').textContent = searchQuery ? filtered.length + ' из ' + all.length : '';

  if (!filtered.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = all.length ? 'ничего не найдено' : 'список пуст';
    list.appendChild(li);
    return;
  }

  filtered.slice(0, 500).forEach((s) => {
    const li = document.createElement('li');
    const host = document.createElement('span');
    host.className = 'li-host';
    host.textContent = s;
    const tag = document.createElement('span');
    const d = decide(Object.assign({}, collect(), { sites: all }), s);
    tag.className = 'li-tag ' + (d.action === 'proxy' ? 'proxy' : 'direct');
    tag.textContent = d.action === 'proxy' ? 'прокси' : 'напрямую';
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Удалить';
    del.addEventListener('click', () => {
      $('sitesText').value = all.filter((x) => x !== s).join('\n');
      renderSites();
    });
    li.append(host, tag, del);
    list.appendChild(li);
  });
}

/* ---------- правила ---------- */

function renderRules() {
  const list = $('ruleList');
  list.textContent = '';
  $('rulesCount').textContent = String(state.overrides.length);
  if (!state.overrides.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'правил нет';
    list.appendChild(li);
    return;
  }
  state.overrides.forEach((o) => {
    const li = document.createElement('li');
    const host = document.createElement('span');
    host.className = 'li-host';
    host.textContent = o.host;
    const tag = document.createElement('span');
    tag.className = 'li-tag ' + (o.action === 'direct' ? 'direct' : 'proxy');
    tag.textContent = o.action === 'direct' ? 'напрямую' : 'прокси';
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.addEventListener('click', async () => {
      state.overrides = state.overrides.filter((x) => x.host !== o.host);
      await chrome.storage.local.set({ overrides: state.overrides });
      renderRules();
      save({ force: true });
    });
    li.append(host, tag, del);
    list.appendChild(li);
  });
}

/* ---------- проверка прокси ---------- */

async function fetchGeo(timeout) {
  const run = async (url, ms) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      return JSON.parse(await res.text());
    } finally { clearTimeout(t); }
  };
  try {
    const j = await run('https://ipinfo.io/json', timeout);
    if (j && j.ip) return { ok: true, ip: j.ip, country: j.country || '', city: j.city || '' };
  } catch (e) { /* next */ }
  try {
    const j = await run('https://ipwho.is/', timeout);
    if (j && j.success !== false && j.ip) return { ok: true, ip: j.ip, country: j.country_code || '', city: j.city || '' };
  } catch (e) { /* none */ }
  return { ok: false };
}

async function withTempProxy(endpoint, fn) {
  const started = Date.now();
  await chrome.proxy.settings.set({
    value: { mode: 'pac_script', pacScript: { data: 'function FindProxyForURL(){return ' + JSON.stringify(endpoint) + ';}', mandatory: true } },
    scope: 'regular'
  });
  try {
    const res = await fn();
    res.ms = Date.now() - started;
    return res;
  } finally {
    await applyConfig(collect(), { force: true });
  }
}

/* ---------- диагностика ---------- */

async function refreshDiag() {
  const rows = [];
  const add = (k, v, cls) => rows.push([k, v, cls || '']);
  const cfg = collect();
  add('режим', cfg.mode);
  add('endpoint', buildTarget(cfg) || '—');

  try {
    const s = await chrome.proxy.settings.get({ incognito: false });
    const pac = (s.value && s.value.pacScript && s.value.pacScript.data) || '';
    add('применено', (s.value && s.value.mode) + (pac ? ' · ' + pac.length + ' Б' : ''), s.value && s.value.mode === 'pac_script' ? 'good' : 'bad');
    add('контроль', s.levelOfControl || '—', s.levelOfControl === 'controlled_by_this_extension' ? 'good' : 'bad');
  } catch (e) { add('применено', 'ошибка чтения', 'bad'); }

  try {
    const st = await chrome.runtime.sendMessage({ type: 'status' });
    if (st) {
      add('версия попапа', MY_VERSION);
      add('версия воркера', st.version || '—', st.version === MY_VERSION ? 'good' : 'bad');
      add('PAC-хэш', st.hash || '—');
      add('последняя ошибка', st.lastError || 'нет');
    } else {
      add('service worker', 'не отвечает', 'bad');
    }
  } catch (e) { add('service worker', 'не отвечает', 'bad'); }

  const dl = $('diagList');
  dl.textContent = '';
  rows.forEach(([k, v, cls]) => {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v; if (cls) dd.className = cls;
    dl.append(dt, dd);
  });
}

/* ---------- загрузка ---------- */

async function load() {
  const s = await chrome.storage.local.get(null);
  state.mode = normalizeMode(s.mode);
  state.theme = THEMES.indexOf(s.theme) === -1 ? 'auto' : s.theme;
  state.profiles = Array.isArray(s.profiles) ? s.profiles.filter((p) => p && p.id && p.name) : [];
  state.profileId = state.profiles.some((p) => p.id === s.proxyProfileId) ? s.proxyProfileId : '';
  state.backupId = state.profiles.some((p) => p.id === s.backupProfileId) ? s.backupProfileId : '';
  state.overrides = normalizeOverrides(s.overrides);

  const p = Object.assign({}, DEFAULT_PROXY, s.proxy || {});
  fillProxyFields(p);
  $('enabled').checked = !!s.enabled;
  $('fallback').checked = !!s.fallbackDirect;
  $('sitesText').value = (s.sites || []).join('\n');

  applyTheme();
  document.querySelectorAll('#optModes .segment').forEach((b) => b.classList.toggle('is-active', b.dataset.mode === state.mode));
  $('modeNote').textContent = MODE_UI[state.mode];
  renderProfiles();
  renderSites();
  renderRules();
  paintStatus(collect());
  refreshDiag();
}

/* ---------- события ---------- */

document.addEventListener('DOMContentLoaded', () => {
  load();

  document.querySelectorAll('#optModes .segment').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mode = normalizeMode(btn.dataset.mode);
      document.querySelectorAll('#optModes .segment').forEach((b) => b.classList.toggle('is-active', b === btn));
      $('modeNote').textContent = MODE_UI[state.mode];
      renderSites();
      paintStatus(collect());
    });
  });

  $('themeBtn').addEventListener('click', () => {
    state.theme = THEMES[(THEMES.indexOf(state.theme) + 1) % THEMES.length];
    applyTheme();
    chrome.storage.local.set({ theme: state.theme });
  });

  $('profileSelect').addEventListener('change', (e) => {
    const id = e.target.value;
    if (!id) { state.profileId = ''; renderProfiles(); persistProfiles(); return; }
    const p = state.profiles.find((x) => x.id === id);
    if (!p) return;
    state.profileId = p.id;
    fillProxyFields(p);
    renderProfiles();
    paintStatus(collect());
    persistProfiles();
    save({ force: true });
  });

  $('profileSave').addEventListener('click', () => {
    if (state.profileId) {
      const p = state.profiles.find((x) => x.id === state.profileId);
      if (p) { Object.assign(p, proxyFields()); persistProfiles(); renderProfiles(); showMsg('Профиль обновлён', 'ok'); return; }
    }
    openAction('name');
  });
  $('profileRename').addEventListener('click', () => openAction('rename'));
  $('profileDelete').addEventListener('click', () => openAction('confirm', 'Удалить выбранный профиль?'));
  $('profileOk').addEventListener('click', commitAction);
  $('profileCancel').addEventListener('click', closeAction);

  $('backupSelect').addEventListener('change', (e) => { state.backupId = e.target.value || ''; persistProfiles(); paintStatus(collect()); });

  $('save').addEventListener('click', () => save({ force: true }));
  $('enabled').addEventListener('change', () => save({ force: true }));

  ['scheme', 'host', 'port', 'user', 'pass'].forEach((id) => $(id).addEventListener('input', () => paintStatus(collect())));

  $('search').addEventListener('input', (e) => { searchQuery = e.target.value.trim(); renderSites(); });
  $('sitesText').addEventListener('input', () => renderSites());

  $('addRule').addEventListener('click', async () => {
    const host = normalizeSite($('newRuleHost').value);
    if (!host) { showMsg('Укажите домен для правила', 'err'); return; }
    const action = $('newRuleAction').value === 'direct' ? 'direct' : 'proxy';
    state.overrides = state.overrides.filter((o) => o.host !== host);
    state.overrides.push({ host: host, action: action });
    await chrome.storage.local.set({ overrides: state.overrides });
    $('newRuleHost').value = '';
    renderRules();
    save({ force: true });
  });

  $('importTxt').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const txt = await f.text();
    const incoming = normalizeSites(txt.replace(/^\uFEFF/, ''));
    $('sitesText').value = normalizeSites(currentSites().concat(incoming)).join('\n');
    renderSites();
    showMsg('Импортировано: ' + siteWord(incoming.length), 'ok');
    e.target.value = '';
  });

  $('exportTxt').addEventListener('click', () => {
    const blob = new Blob([currentSites().join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'proxy-sites.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  });

  $('clearSites').addEventListener('click', () => { $('sitesText').value = ''; renderSites(); showMsg('Список очищен', 'warn'); });

  $('exportCfg').addEventListener('click', () => {
    const data = collect();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'proxy-allowlist-config.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  });

  $('importCfgBtn').addEventListener('click', () => $('cfgInput').click());
  $('cfgInput').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.proxy) fillProxyFields(Object.assign({}, DEFAULT_PROXY, data.proxy));
      if (data.mode) state.mode = normalizeMode(data.mode);
      if (Array.isArray(data.sites)) $('sitesText').value = normalizeSites(data.sites).join('\n');
      if (Array.isArray(data.overrides)) state.overrides = normalizeOverrides(data.overrides);
      if (typeof data.fallbackDirect === 'boolean') $('fallback').checked = data.fallbackDirect;
      if (typeof data.enabled === 'boolean') $('enabled').checked = data.enabled;
      document.querySelectorAll('#optModes .segment').forEach((b) => b.classList.toggle('is-active', b.dataset.mode === state.mode));
      $('modeNote').textContent = MODE_UI[state.mode];
      renderSites(); renderRules();
      showMsg('Конфигурация загружена — проверьте и сохраните', 'ok');
    } catch (err) {
      showMsg('Не удалось прочитать JSON: ' + ((err && err.message) || err), 'err');
    }
    e.target.value = '';
  });

  $('testBtn').addEventListener('click', async () => {
    const endpoint = proxyEndpoint(proxyFields());
    if (!endpoint) { showMsg('Заполните адрес и порт прокси', 'err'); return; }
    showMsg('Проверяю через прокси…', '');
    const saved = collect();
    const res = await withTempProxy(endpoint, () => fetchGeo(10000));
    if (!res.ok) { showMsg('Прокси не отвечает', 'err'); return; }
    showMsg('Через прокси: ' + (res.country || '?') + (res.city ? ', ' + res.city : '') + ' · ' + res.ip + ' · ' + res.ms + ' мс', 'ok');
    paintStatus(saved);
  });

  $('pingAll').addEventListener('click', async () => {
    if (!state.profiles.length) { showMsg('Нет сохранённых профилей', 'err'); return; }
    const out = [];
    showMsg('Замеряю задержку…', '');
    for (const p of state.profiles) {
      const endpoint = proxyEndpoint(p);
      if (!endpoint) { out.push(p.name + ': адрес не задан'); continue; }
      const res = await withTempProxy(endpoint, () => fetchGeo(9000));
      out.push(p.name + ': ' + (res.ok ? res.ms + ' мс · ' + (res.country || '?') + ' · ' + res.ip : 'нет ответа'));
    }
    $('pingResult').textContent = out.join(' · ');
    showMsg('Готово', 'ok');
  });

  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (state.theme === 'auto') applyTheme();
  });
});
