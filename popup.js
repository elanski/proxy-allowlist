const $ = (id) => document.getElementById(id);
const MY_VERSION = chrome.runtime.getManifest().version;

const MODE_UI = {
  allowlist: { note: 'Через прокси только сайты из списка, остальное — напрямую', sitesTitle: 'Сайты через прокси', usesSites: true },
  blocklist: { note: 'Через прокси всё, кроме сайтов из списка', sitesTitle: 'Исключения — напрямую', usesSites: true },
  global: { note: 'Весь трафик через прокси, список не используется', sitesTitle: 'Сайты через прокси', usesSites: false }
};

const THEMES = ['auto', 'dark', 'light'];
const THEME_TITLE = { auto: 'Тема: как в системе', dark: 'Тема: тёмная', light: 'Тема: светлая' };

const COUNTRY_RU = {
  RU: 'Россия', NL: 'Нидерланды', DE: 'Германия', US: 'США', GB: 'Великобритания',
  TR: 'Турция', KZ: 'Казахстан', UZ: 'Узбекистан', UA: 'Украина', BY: 'Беларусь',
  FR: 'Франция', FI: 'Финляндия', SE: 'Швеция', PL: 'Польша', CH: 'Швейцария',
  SG: 'Сингапур', JP: 'Япония', KR: 'Корея', HK: 'Гонконг', TW: 'Тайвань',
  CA: 'Канада', AE: 'ОАЭ', QA: 'Катар', SA: 'Саудовская Аравия', IL: 'Израиль',
  IN: 'Индия', ID: 'Индонезия', MY: 'Малайзия', TH: 'Таиланд', VN: 'Вьетнам',
  CN: 'Китай', AU: 'Австралия', BR: 'Бразилия', AR: 'Аргентина', MX: 'Мексика',
  CL: 'Чили', ZA: 'ЮАР', EG: 'Египет', IT: 'Италия', ES: 'Испания',
  PT: 'Португалия', CZ: 'Чехия', AT: 'Австрия', BE: 'Бельгия', DK: 'Дания',
  NO: 'Норвегия', IE: 'Ирландия', IS: 'Исландия', LU: 'Люксембург', RO: 'Румыния',
  BG: 'Болгария', RS: 'Сербия', HR: 'Хорватия', SI: 'Словения', SK: 'Словакия',
  HU: 'Венгрия', GR: 'Греция', CY: 'Кипр', LT: 'Литва', LV: 'Латвия',
  EE: 'Эстония', MD: 'Молдова', GE: 'Грузия', AM: 'Армения', AZ: 'Азербайджан',
  KG: 'Киргизия', TJ: 'Таджикистан', TM: 'Туркменистан', MN: 'Монголия'
};

const state = { mode: 'allowlist', theme: 'auto', profiles: [], profileId: '', backupId: '', overrides: [] };
let actionMode = '';
let undoAction = null;

/* ---------- утилиты ---------- */

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

function siteWord(n) {
  return n + ' ' + plural(n, 'сайт', 'сайта', 'сайтов');
}

function prettyEndpoint(proxy) {
  const host = String(proxy.host || '').trim();
  const port = String(proxy.port || '').trim();
  if (!host || !port) return '';
  return String(proxy.scheme || 'http') + '://' + host + ':' + port;
}

function countryLabel(code, name) {
  const c = String(code || '').trim().toUpperCase();
  if (COUNTRY_RU[c]) return COUNTRY_RU[c] + ' (' + c + ')';
  if (name) return String(name);
  return c || '';
}

/* ---------- профили ---------- */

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

function defaultProfileName(p) {
  return p.host ? p.host + ':' + p.port : 'Новый прокси';
}

function renderProfiles() {
  const sel = $('profileSelect');
  sel.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = state.profiles.length ? '— не выбран —' : 'нет сохранённых';
  sel.appendChild(none);
  state.profiles.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    sel.appendChild(opt);
  });
  sel.value = state.profileId || '';
  $('profileDelete').disabled = !state.profileId;
  $('profileRename').disabled = !state.profileId;
  renderBackupSelect();
  updateDirty();
}

function renderBackupSelect() {
  const sel = $('backupSelect');
  sel.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '— нет —';
  sel.appendChild(none);
  state.profiles.forEach((p) => {
    if (p.id === state.profileId) return;
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    sel.appendChild(opt);
  });
  sel.value = state.backupId || '';
}

function updateDirty() {
  const sel = $('profileSelect');
  const p = state.profiles.find((x) => x.id === state.profileId);
  if (!p) { sel.classList.remove('is-dirty'); sel.title = ''; return; }
  const cur = proxyFields();
  const dirty = cur.scheme !== p.scheme || cur.host !== p.host || cur.port !== p.port ||
    cur.username !== p.username || cur.password !== p.password;
  sel.classList.toggle('is-dirty', dirty);
  sel.title = dirty ? 'Есть несохранённые изменения в профиле' : '';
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
  $('profileOk').textContent = mode === 'name' ? 'Сохранить' : mode === 'rename' ? 'Ок' : 'Удалить';
  $('profileOk').classList.toggle('is-danger', mode === 'confirm');
  if (isName) {
    const p = state.profiles.find((x) => x.id === state.profileId);
    $('profileName').value = mode === 'rename' && p ? p.name : defaultProfileName(proxyFields());
    setTimeout(() => { $('profileName').focus(); $('profileName').select(); }, 30);
  } else {
    $('profileConfirmText').textContent = text || '';
  }
}

function closeAction() {
  actionMode = '';
  $('profileAction').hidden = true;
  $('profileOk').classList.remove('is-danger');
}

function applyProfile(id) {
  const p = state.profiles.find((x) => x.id === id);
  if (!p) return;
  fillProxyFields(p);
  state.profileId = p.id;
  if (state.backupId === p.id) state.backupId = '';
  renderProfiles();
  paintStatus(collect());
  persistProfiles();
  save({ quiet: true });
}

async function saveProfileFlow() {
  const check = validateConfig({ proxy: proxyFields() });
  if (!check.ok) {
    showMsg('Сначала заполните прокси: ' + check.errors[0].toLowerCase(), 'err');
    return;
  }
  if (state.profileId) {
    const p = state.profiles.find((x) => x.id === state.profileId);
    if (p) {
      Object.assign(p, proxyFields());
      await persistProfiles();
      renderProfiles();
      showMsg('Профиль «' + p.name + '» обновлён', 'ok');
      return;
    }
    state.profileId = '';
  }
  openAction('name');
}

async function commitAction() {
  if (actionMode === 'name') {
    const f = proxyFields();
    const name = $('profileName').value.trim() || defaultProfileName(f);
    const p = Object.assign({ id: (crypto.randomUUID ? crypto.randomUUID() : 'p' + Date.now()) }, { name: name }, f);
    state.profiles.push(p);
    state.profileId = p.id;
    await persistProfiles();
    closeAction();
    renderProfiles();
    showMsg('Профиль «' + name + '» сохранён', 'ok');
  } else if (actionMode === 'rename') {
    const p = state.profiles.find((x) => x.id === state.profileId);
    if (!p) { closeAction(); return; }
    const name = $('profileName').value.trim();
    if (!name) { showMsg('Название не может быть пустым', 'err'); return; }
    p.name = name;
    await persistProfiles();
    closeAction();
    renderProfiles();
    showMsg('Профиль переименован в «' + name + '»', 'ok');
  } else if (actionMode === 'confirm') {
    const p = state.profiles.find((x) => x.id === state.profileId);
    const snapshot = state.profiles.slice();
    state.profiles = state.profiles.filter((x) => x.id !== state.profileId);
    if (state.backupId === state.profileId) state.backupId = '';
    state.profileId = '';
    await persistProfiles();
    closeAction();
    renderProfiles();
    showMsg(p ? 'Профиль «' + p.name + '» удалён' : 'Профиль удалён', 'ok', async () => {
      state.profiles = snapshot;
      await persistProfiles();
      renderProfiles();
      save({ quiet: true });
    });
  }
}

/* ---------- конфигурация ---------- */

function collect() {
  const backupProfile = state.profiles.find((x) => x.id === state.backupId);
  return {
    enabled: $('enabled').checked,
    mode: state.mode,
    theme: state.theme,
    proxy: proxyFields(),
    backup: backupProfile
      ? { scheme: backupProfile.scheme, host: backupProfile.host, port: backupProfile.port, username: backupProfile.username, password: backupProfile.password }
      : null,
    sites: normalizeSites($('sites').value),
    overrides: state.overrides.slice(),
    fallbackDirect: $('fallback').checked
  };
}

/* ---------- отрисовка ---------- */

function setStatus(text, endpoint, kind) {
  $('statusText').textContent = text;
  $('statusEndpoint').textContent = endpoint || '';
  $('statusLine').classList.toggle('is-on', kind === 'on');
  $('statusLine').classList.toggle('is-warn', kind === 'warn');
}

function paintStatus(cfg) {
  document.querySelector('.app').classList.toggle('is-off', !cfg.enabled);
  if (!cfg.enabled) { setStatus('выключено', '', 'off'); return; }

  const check = validateSetup(cfg);
  if (!check.ok) { setStatus(check.errors[0], '', 'warn'); return; }

  const endpoint = prettyEndpoint(cfg.proxy);
  const n = cfg.sites.length;
  if (cfg.mode === 'global') setStatus('весь трафик', endpoint, 'on');
  else if (cfg.mode === 'blocklist') setStatus('всё, кроме ' + n + ' ' + plural(n, 'сайта', 'сайтов', 'сайтов'), endpoint, 'on');
  else setStatus(siteWord(n), endpoint, 'on');
}

function renderMode() {
  const conf = MODE_UI[state.mode] || MODE_UI.allowlist;
  document.querySelectorAll('.segment').forEach((btn) => {
    const on = btn.dataset.mode === state.mode;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('modeNote').textContent = conf.note;
  $('sitesTitle').textContent = conf.sitesTitle;
  $('sitesCard').hidden = !conf.usesSites;
}

function renderCount() {
  const n = normalizeSites($('sites').value).length;
  const el = $('count');
  el.textContent = String(n);
  el.classList.toggle('is-live', n > 0);
  return n;
}

function renderRules() {
  const card = $('rulesCard');
  const list = $('rulesList');
  card.hidden = state.overrides.length === 0;
  $('rulesCount').textContent = String(state.overrides.length);
  list.textContent = '';
  state.overrides.forEach((o) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const name = document.createElement('b');
    name.textContent = o.host;
    const act = document.createElement('span');
    act.className = 'chip-act';
    act.textContent = o.action === 'direct' ? 'напрямую' : 'прокси';
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Убрать правило';
    del.setAttribute('aria-label', 'Убрать правило для ' + o.host);
    del.addEventListener('click', async () => {
      state.overrides = state.overrides.filter((x) => x.host !== o.host);
      await chrome.storage.local.set({ overrides: state.overrides });
      renderRules();
      paintStatus(collect());
      save({ quiet: true });
    });
    chip.append(name, act, del);
    list.appendChild(chip);
  });
}

function showMsg(text, kind, undo) {
  const el = $('msg');
  el.textContent = text || '';
  undoAction = undo || null;
  if (text && undo) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'undo';
    btn.textContent = 'Отменить';
    btn.addEventListener('click', async () => {
      const fn = undoAction;
      undoAction = null;
      showMsg('');
      if (fn) await fn();
    });
    el.appendChild(document.createTextNode(' '));
    el.appendChild(btn);
  }
  el.className = 'msg' + (text ? ' is-visible' : '') + (kind ? ' is-' + kind : '');
}

/* ---------- тема ---------- */

function resolveTheme(mode) {
  if (mode === 'light' || mode === 'dark') return mode;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyTheme() {
  document.documentElement.dataset.theme = resolveTheme(state.theme);
  $('themeBtn').dataset.mode = state.theme;
  $('themeBtn').title = THEME_TITLE[state.theme];
}

/* ---------- применение ---------- */

async function appliedMismatch(cfg) {
  let s;
  try { s = await chrome.proxy.settings.get({ incognito: false }); } catch (e) { return ''; }
  const value = (s && s.value) || {};
  if (cfg.enabled === false) return '';
  if (value.mode !== 'pac_script') return 'Прокси не применён: Chrome в режиме «' + (value.mode || '?') + '»';
  const pac = (value.pacScript && value.pacScript.data) || '';
  if (pac.indexOf('var MODE = "' + cfg.mode + '"') === -1) {
    return 'Применён устаревший или чужой PAC — перезагрузите расширение: chrome://extensions → ⟳';
  }
  return '';
}

async function applyNowLocal(cfg, force) {
  const res = await applyConfig(cfg, { force: !!force });
  try { await chrome.runtime.sendMessage({ type: 'apply' }); } catch (e) { /* воркер может быть недоступен */ }
  return res;
}

async function save(options) {
  const cfg = collect();
  const check = validateSetup(cfg);
  const quiet = options && options.quiet;

  if (cfg.enabled && !check.ok) {
    paintStatus(cfg);
    if (!quiet) showMsg(check.errors.join(' · '), 'err');
    return false;
  }

  await chrome.storage.local.set(cfg);
  const res = await applyNowLocal(cfg, false);
  paintStatus(cfg);
  refreshDiag();

  if (res && res.applied) {
    if (!quiet) {
      const endpoint = prettyEndpoint(cfg.proxy);
      const text = cfg.mode === 'global'
        ? 'Готово — весь трафик через ' + endpoint
        : cfg.mode === 'blocklist'
          ? 'Готово — всё через ' + endpoint + ', кроме ' + siteWord(cfg.sites.length)
          : 'Готово — ' + siteWord(cfg.sites.length) + ' через ' + endpoint;
      showMsg(text, 'ok');
    }
  } else if (res && res.reason === 'unchanged') {
    if (!quiet) showMsg('Настройки уже применены', 'ok');
  } else if (res && res.reason === 'disabled') {
    if (!quiet) showMsg('Сохранено, прокси выключен', 'ok');
  } else if (res && res.error) {
    showMsg('Ошибка: ' + res.error, 'err');
  } else if (!quiet) {
    showMsg('Сохранено', 'ok');
  }

  const mismatch = await appliedMismatch(cfg);
  if (mismatch) showMsg(mismatch, 'err');
  return true;
}

/* ---------- проверка прокси ---------- */

function testPac(endpoint) {
  return 'function FindProxyForURL(url, host) { return ' + JSON.stringify(endpoint) + '; }';
}

async function fetchGeo(timeout) {
  const run = async (url, ms) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      return JSON.parse(await res.text());
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const j = await run('https://ipinfo.io/json', timeout);
    if (j && j.ip) return { ok: true, ip: String(j.ip), country: countryLabel(j.country, ''), city: j.city || '' };
  } catch (e) { /* второй сервис */ }
  try {
    const j = await run('https://ipwho.is/', timeout);
    if (j && j.success !== false && j.ip) {
      return { ok: true, ip: String(j.ip), country: countryLabel(j.country_code, j.country), city: j.city || '' };
    }
  } catch (e) { /* без гео */ }
  return { ok: false, error: 'geo-сервисы не ответили' };
}

async function testProxyFull(cfg) {
  const endpoint = proxyEndpoint(cfg.proxy || {});
  if (!endpoint) return { ok: false, via: { ok: false, error: 'прокси не задан (адрес/порт)' } };

  const started = Date.now();
  let direct = { ok: false };
  let via = { ok: false };

  try {
    await chrome.proxy.settings.clear({ scope: 'regular' });
    direct = await fetchGeo(8000);

    await chrome.proxy.settings.set({
      value: { mode: 'pac_script', pacScript: { data: testPac(endpoint), mandatory: true } },
      scope: 'regular'
    });
    via = await fetchGeo(10000);
    via.endpoint = endpoint;
  } catch (e) {
    via = { ok: false, error: (e && e.message) || String(e), endpoint: endpoint };
  } finally {
    await applyConfig(cfg, { force: true });
  }

  const same = !!(direct.ok && via.ok && direct.ip && via.ip && direct.ip === via.ip);
  return { ok: !!via.ok, direct: direct, via: via, same: same, ms: Date.now() - started };
}

/* ---------- диагностика ---------- */

async function refreshDiag() {
  const cfg = collect();
  const rows = [];
  const add = (k, v, cls) => rows.push([k, v, cls || '']);

  add('режим', cfg.mode);
  add('состояние', cfg.enabled ? 'включено' : 'выключено', cfg.enabled ? 'good' : '');
  add('endpoint', buildTarget(cfg) || '—');
  add('правил по хостам', String(state.overrides.length));

  let applied = '';
  try {
    const s = await chrome.proxy.settings.get({ incognito: false });
    const pac = (s.value && s.value.pacScript && s.value.pacScript.data) || '';
    applied = (s.value && s.value.mode) + (pac ? ' · ' + pac.length + ' Б' : '');
    add('применено в Chrome', applied, s.value && s.value.mode === 'pac_script' ? 'good' : 'bad');
    add('контроль', s.levelOfControl || '—', s.levelOfControl === 'controlled_by_this_extension' ? 'good' : 'bad');
  } catch (e) {
    add('применено в Chrome', 'ошибка чтения', 'bad');
  }

  try {
    const st = await chrome.runtime.sendMessage({ type: 'status' });
    if (st) {
      add('версия попапа', MY_VERSION);
      add('версия воркера', st.version || '—', st.version === MY_VERSION ? 'good' : 'bad');
      add('PAC-хэш', st.hash || '—');
      add('последняя ошибка', st.lastError || 'нет');
    } else {
      add('service worker', 'не отвечает (старая копия?)', 'bad');
      add('версия попапа', MY_VERSION);
    }
  } catch (e) {
    add('service worker', 'не отвечает', 'bad');
    add('версия попапа', MY_VERSION);
  }

  const dl = $('diagList');
  dl.textContent = '';
  rows.forEach(([k, v, cls]) => {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    if (cls) dd.className = cls;
    dl.append(dt, dd);
  });
}

/* ---------- импорт/экспорт списка ---------- */

function parseListFile(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!raw) return [];
  if (raw.charAt(0) === '{' || raw.charAt(0) === '[') {
    try {
      const data = JSON.parse(raw);
      if (Array.isArray(data)) return normalizeSites(data);
      if (data && Array.isArray(data.sites)) return normalizeSites(data.sites);
      if (data && typeof data === 'object') return normalizeSites(Object.keys(data));
    } catch (e) { /* не JSON */ }
  }
  return normalizeSites(raw);
}

function mergeSites(current, incoming) {
  const seen = new Set(current);
  const added = [];
  incoming.forEach((s) => { if (!seen.has(s)) { seen.add(s); added.push(s); } });
  return { list: current.concat(added), added: added.length };
}

function exportList() {
  const cfg = collect();
  const head = [
    '# Proxy Allowlist — список сайтов',
    '# режим: ' + cfg.mode,
    ''
  ].join('\n');
  const blob = new Blob([head + cfg.sites.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'proxy-sites-' + new Date().toISOString().slice(0, 10) + '.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showMsg('Список сохранён в файл — ' + siteWord(cfg.sites.length), 'ok');
}

async function importFromFile(file) {
  try {
    const incoming = parseListFile(await file.text());
    if (!incoming.length) { showMsg('В файле не найдено ни одного домена', 'err'); return; }
    const current = normalizeSites($('sites').value);
    const merged = mergeSites(current, incoming);
    $('sites').value = merged.list.join('\n');
    renderCount();
    paintStatus(collect());
    const skipped = incoming.length - merged.added;
    showMsg('Импорт: в файле ' + siteWord(incoming.length) + ', добавлено ' + merged.added +
      (skipped > 0 ? ', уже было в списке: ' + skipped : ''), 'ok');
    if ($('enabled').checked) save({ quiet: true });
  } catch (err) {
    showMsg('Не удалось прочитать файл: ' + ((err && err.message) || err), 'err');
  }
}

/* ---------- данные ---------- */

async function load() {
  const stored = await chrome.storage.local.get(null);
  const proxy = Object.assign({}, DEFAULT_PROXY, stored.proxy || {});
  state.mode = normalizeMode(stored.mode);
  state.theme = THEMES.indexOf(stored.theme) === -1 ? 'auto' : stored.theme;
  state.profiles = Array.isArray(stored.profiles) ? stored.profiles.filter((p) => p && p.id && p.name) : [];
  state.profileId = state.profiles.some((p) => p.id === stored.proxyProfileId) ? stored.proxyProfileId : '';
  state.backupId = state.profiles.some((p) => p.id === stored.backupProfileId) ? stored.backupProfileId : '';
  state.overrides = normalizeOverrides(stored.overrides);

  applyTheme();
  $('scheme').value = proxy.scheme || 'socks5';
  $('host').value = proxy.host || '';
  $('port').value = proxy.port || '';
  $('user').value = proxy.username || '';
  $('pass').value = proxy.password || '';
  $('enabled').checked = !!stored.enabled;
  $('fallback').checked = !!stored.fallbackDirect;
  $('sites').value = (stored.sites || []).join('\n');

  renderMode();
  renderCount();
  renderProfiles();
  renderRules();
  paintStatus(collect());
  refreshDiag();

  const cfg = collect();
  if (cfg.enabled) {
    const mismatch = await appliedMismatch(cfg);
    if (mismatch) {
      await applyNowLocal(cfg, true);
      paintStatus(collect());
    }
  }
}

/* ---------- события ---------- */

async function addCurrentHost() {
  let host = '';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    host = new URL(tab && tab.url || '').hostname.toLowerCase().replace(/^www\./, '');
  } catch (e) { host = ''; }
  if (!host) { showMsg('Не удалось определить сайт активной вкладки', 'err'); return; }

  if (state.mode === 'allowlist') {
    const sites = normalizeSites($('sites').value);
    if (sites.indexOf(host) === -1) {
      sites.push(host);
      $('sites').value = sites.join('\n');
      renderCount();
    }
    showMsg('«' + host + '» добавлен в список через прокси', 'ok');
  } else {
    state.overrides = state.overrides.filter((o) => o.host !== host);
    state.overrides.push({ host: host, action: 'proxy' });
    await chrome.storage.local.set({ overrides: state.overrides });
    renderRules();
    showMsg('«' + host + '» теперь идёт через прокси', 'ok');
  }
  paintStatus(collect());
  if ($('enabled').checked) save({ quiet: true });
}

document.addEventListener('DOMContentLoaded', () => {
  load();

  document.querySelectorAll('.segment').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.mode === state.mode) return;
      state.mode = normalizeMode(btn.dataset.mode);
      renderMode();
      renderCount();
      showMsg('');
      const cfg = collect();
      const check = validateSetup(cfg);
      if (!check.ok) { paintStatus(cfg); showMsg(check.errors.join(' · '), 'err'); return; }
      $('enabled').checked = true;
      paintStatus(collect());
      save();
    });
  });

  $('themeBtn').addEventListener('click', () => {
    state.theme = THEMES[(THEMES.indexOf(state.theme) + 1) % THEMES.length];
    applyTheme();
    chrome.storage.local.set({ theme: state.theme });
  });

  $('sites').addEventListener('input', () => { renderCount(); paintStatus(collect()); });

  ['scheme', 'host', 'port', 'user', 'pass'].forEach((id) => {
    $(id).addEventListener('input', () => { paintStatus(collect()); updateDirty(); });
    $(id).addEventListener('change', () => { paintStatus(collect()); updateDirty(); });
  });

  $('profileSelect').addEventListener('change', (e) => {
    const id = e.target.value;
    closeAction();
    showMsg('');
    if (!id) { state.profileId = ''; renderProfiles(); persistProfiles(); return; }
    applyProfile(id);
  });

  $('backupSelect').addEventListener('change', (e) => {
    state.backupId = e.target.value || '';
    persistProfiles();
    paintStatus(collect());
    if ($('enabled').checked) save({ quiet: true });
  });

  $('profileSave').addEventListener('click', () => saveProfileFlow());
  $('profileOk').addEventListener('click', () => commitAction());
  $('profileCancel').addEventListener('click', () => { closeAction(); showMsg(''); });
  $('profileRename').addEventListener('click', () => { if (state.profileId) openAction('rename'); });
  $('profileDelete').addEventListener('click', () => {
    const p = state.profiles.find((x) => x.id === state.profileId);
    if (p) openAction('confirm', 'Удалить профиль «' + p.name + '»?');
  });
  $('profileName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitAction(); }
    if (e.key === 'Escape') { e.preventDefault(); closeAction(); }
  });

  $('fallback').addEventListener('change', () => paintStatus(collect()));
  $('enabled').addEventListener('change', () => { paintStatus(collect()); save({ quiet: true }); });
  $('save').addEventListener('click', () => save());
  $('addCurrent').addEventListener('click', addCurrentHost);

  $('importBtn').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) await importFromFile(file);
    e.target.value = '';
  });
  $('exportBtn').addEventListener('click', exportList);

  $('clear').addEventListener('click', () => {
    const snapshot = $('sites').value;
    $('sites').value = '';
    renderCount();
    paintStatus(collect());
    showMsg('Список очищен — не забудьте применить', 'warn', () => {
      $('sites').value = snapshot;
      renderCount();
      paintStatus(collect());
    });
  });

  // drag&drop списка
  const sitesCard = $('sitesCard');
  ['dragenter', 'dragover'].forEach((ev) => sitesCard.addEventListener(ev, (e) => {
    e.preventDefault();
    sitesCard.classList.add('is-dragover');
  }));
  ['dragleave', 'drop'].forEach((ev) => sitesCard.addEventListener(ev, (e) => {
    e.preventDefault();
    sitesCard.classList.remove('is-dragover');
  }));
  sitesCard.addEventListener('drop', async (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) await importFromFile(file);
  });

  $('proxyTest').addEventListener('click', async () => {
    showMsg('Проверяю через прокси…', '');
    const cfg = collect();
    const res = await testProxyFull(cfg);
    if (!res.ok) {
      showMsg('Прокси не отвечает: ' + ((res.via && res.via.error) || 'неизвестная ошибка'), 'err');
      return;
    }
    const viaStr = res.via.country + (res.via.city ? ', ' + res.via.city : '') + ' · ' + res.via.ip;
    const dirStr = res.direct.ok ? res.direct.country + ' · ' + res.direct.ip : 'не определить';
    if (res.same) {
      showMsg('Прокси отвечает, но exit-IP совпадает с прямым (' + viaStr + ') — трафик выходит из той же точки', 'warn');
    } else {
      showMsg('Через прокси: ' + viaStr + ' · напрямую было: ' + dirStr + ' · ' + res.ms + ' мс · v' + MY_VERSION, 'ok');
    }
  });

  $('diag').addEventListener('toggle', () => { if ($('diag').open) refreshDiag(); });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(); }
  });

  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (state.theme === 'auto') applyTheme();
  });
});
