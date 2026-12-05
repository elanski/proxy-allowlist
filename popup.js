const $ = (id) => document.getElementById(id);
const MY_VERSION = chrome.runtime.getManifest().version;

const MODE_UI = {
  allowlist: {
    note: 'Через прокси только сайты из списка, остальное — напрямую',
    sitesTitle: 'Сайты через прокси',
    usesSites: true
  },
  blocklist: {
    note: 'Через прокси всё, кроме сайтов из списка',
    sitesTitle: 'Исключения — напрямую',
    usesSites: true
  },
  global: {
    note: 'Весь трафик идёт через прокси, список не используется',
    sitesTitle: 'Сайты через прокси',
    usesSites: false
  }
};

const THEMES = ['auto', 'dark', 'light'];
const THEME_TITLE = {
  auto: 'Тема: как в системе',
  dark: 'Тема: тёмная',
  light: 'Тема: светлая'
};

const DEFAULTS = {
  enabled: false,
  mode: 'allowlist',
  theme: 'auto',
  proxy: { scheme: 'socks5', host: '', port: '', username: '', password: '' },
  sites: [],
  fallbackDirect: false
};

const state = { mode: 'allowlist', theme: 'auto' };
let profiles = [];
let profileId = '';
let actionMode = '';

/* ---------- profiles ---------- */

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

function profileLabel(p) {
  return p.name;
}

function defaultProfileName(p) {
  return p.host ? p.host + ':' + p.port : 'Новый прокси';
}

function renderProfiles() {
  const sel = $('profileSelect');
  sel.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = profiles.length ? '— не выбран —' : 'нет сохранённых';
  sel.appendChild(none);
  profiles.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = profileLabel(p);
    sel.appendChild(opt);
  });
  sel.value = profileId || '';
  $('profileDelete').disabled = !profileId;
  $('profileRename').disabled = !profileId;
  updateDirty();
}

function updateDirty() {
  const sel = $('profileSelect');
  const p = profiles.find((x) => x.id === profileId);
  if (!p) { sel.classList.remove('is-dirty'); sel.title = ''; return; }
  const cur = proxyFields();
  const dirty = cur.scheme !== p.scheme || cur.host !== p.host || cur.port !== p.port ||
    cur.username !== p.username || cur.password !== p.password;
  sel.classList.toggle('is-dirty', dirty);
  sel.title = dirty ? 'Есть несохранённые изменения в профиле' : '';
}

function persistProfiles() {
  return chrome.storage.local.set({ profiles: profiles, proxyProfileId: profileId });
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
    const p = profiles.find((x) => x.id === profileId);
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
  const p = profiles.find((x) => x.id === id);
  if (!p) return;
  fillProxyFields(p);
  profileId = p.id;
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
  if (profileId) {
    const p = profiles.find((x) => x.id === profileId);
    if (!p) { profileId = ''; renderProfiles(); }
    else {
      Object.assign(p, proxyFields());
      await persistProfiles();
      renderProfiles();
      showMsg('Профиль «' + p.name + '» обновлён', 'ok');
      return;
    }
  }
  openAction('name');
}

async function commitAction() {
  if (actionMode === 'name') {
    const f = proxyFields();
    const name = $('profileName').value.trim() || defaultProfileName(f);
    const p = Object.assign({ id: (crypto.randomUUID ? crypto.randomUUID() : 'p' + Date.now()) }, { name: name }, f);
    profiles.push(p);
    profileId = p.id;
    await persistProfiles();
    closeAction();
    renderProfiles();
    showMsg('Профиль «' + name + '» сохранён', 'ok');
  } else if (actionMode === 'rename') {
    const p = profiles.find((x) => x.id === profileId);
    if (!p) { closeAction(); return; }
    const name = $('profileName').value.trim();
    if (!name) { showMsg('Название не может быть пустым', 'err'); return; }
    p.name = name;
    await persistProfiles();
    closeAction();
    renderProfiles();
    showMsg('Профиль переименован в «' + name + '»', 'ok');
  } else if (actionMode === 'confirm') {
    const p = profiles.find((x) => x.id === profileId);
    profiles = profiles.filter((x) => x.id !== profileId);
    profileId = '';
    await persistProfiles();
    closeAction();
    renderProfiles();
    showMsg(p ? 'Профиль «' + p.name + '» удалён' : 'Профиль удалён', 'ok');
  }
}


/* ---------- helpers ---------- */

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

function collect() {
  return {
    enabled: $('enabled').checked,
    mode: state.mode,
    theme: state.theme,
    proxy: {
      scheme: $('scheme').value,
      host: $('host').value.trim(),
      port: $('port').value.trim(),
      username: $('user').value.trim(),
      password: $('pass').value
    },
    sites: normalizeSites($('sites').value),
    fallbackDirect: $('fallback').checked
  };
}

/* ---------- theme ---------- */

function resolveTheme(mode) {
  if (mode === 'light' || mode === 'dark') return mode;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyTheme() {
  document.documentElement.dataset.theme = resolveTheme(state.theme);
  const btn = $('themeBtn');
  btn.dataset.mode = state.theme;
  btn.title = THEME_TITLE[state.theme];
}

/* ---------- status ---------- */

function setStatus(text, endpoint, kind) {
  $('statusText').textContent = text;
  $('statusEndpoint').textContent = endpoint || '';
  const el = $('statusLine');
  el.classList.toggle('is-on', kind === 'on');
  el.classList.toggle('is-warn', kind === 'warn');
}

function paintStatus(cfg) {
  document.querySelector('.app').classList.toggle('is-off', !cfg.enabled);

  if (!cfg.enabled) {
    setStatus('выключено', '', 'off');
    return;
  }
  const check = validateSetup(cfg);
  if (!check.ok) {
    setStatus(check.errors[0], '', 'warn');
    return;
  }
  const endpoint = prettyEndpoint(cfg.proxy);
  const n = cfg.sites.length;
  if (cfg.mode === 'global') {
    setStatus('весь трафик', endpoint, 'on');
  } else if (cfg.mode === 'blocklist') {
    setStatus('всё, кроме ' + n + ' ' + plural(n, 'сайта', 'сайтов', 'сайтов'), endpoint, 'on');
  } else {
    setStatus(siteWord(n), endpoint, 'on');
  }
}

/* ---------- mode ---------- */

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
  el.classList.toggle('is-live', n > 0 && state.mode !== 'global');
  return n;
}

function showMsg(text, kind) {
  const el = $('msg');
  el.textContent = text || '';
  el.className = 'msg' + (text ? ' is-visible' : '') + (kind ? ' is-' + kind : '');
}

/* ---------- list file I/O ---------- */

function parseListFile(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!raw) return [];
  if (raw.charAt(0) === '{' || raw.charAt(0) === '[') {
    try {
      const data = JSON.parse(raw);
      if (Array.isArray(data)) return normalizeSites(data);
      if (data && Array.isArray(data.sites)) return normalizeSites(data.sites);
      if (data && typeof data === 'object') return normalizeSites(Object.keys(data));
    } catch (e) { /* не JSON — разберём как текст */ }
  }
  return normalizeSites(raw);
}

function mergeSites(current, incoming) {
  const seen = new Set(current);
  const added = [];
  incoming.forEach((s) => {
    if (!seen.has(s)) { seen.add(s); added.push(s); }
  });
  return { list: current.concat(added), added: added.length };
}

function exportList() {
  const cfg = collect();
  const sites = cfg.sites;
  const head = [
    '# Proxy Allowlist — список сайтов',
    '# режим: ' + cfg.mode + (cfg.mode === 'allowlist' ? ' (через прокси только эти сайты)' : cfg.mode === 'blocklist' ? ' (эти сайты — напрямую)' : ''),
    ''
  ].join('\n');
  const blob = new Blob([head + sites.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = 'proxy-sites-' + stamp + '.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showMsg('Список сохранён в файл — ' + siteWord(sites.length), 'ok');
}

/* ---------- persistence ---------- */

async function load() {
  const stored = await chrome.storage.local.get(null);
  const proxy = Object.assign({}, DEFAULTS.proxy, stored.proxy || {});
  state.mode = normalizeMode(stored.mode);
  state.theme = THEMES.includes(stored.theme) ? stored.theme : 'auto';
  applyTheme();

  $('scheme').value = proxy.scheme || 'socks5';
  $('host').value = proxy.host || '';
  $('port').value = proxy.port || '';
  $('user').value = proxy.username || '';
  $('pass').value = proxy.password || '';
  $('enabled').checked = !!stored.enabled;
  $('fallback').checked = !!stored.fallbackDirect;
  $('sites').value = (stored.sites || []).join('\n');

  profiles = Array.isArray(stored.profiles)
    ? stored.profiles.filter((p) => p && p.id && p.name)
    : [];
  profileId = profiles.some((p) => p.id === stored.proxyProfileId) ? stored.proxyProfileId : '';

  renderMode();
  renderCount();
  renderProfiles();
  paintStatus(collect());

  // если в браузере стоит PAC от старой/другой версии — чиним сразу при открытии
  const cfg = collect();
  if (cfg.enabled) {
    const mismatch = await appliedMismatch(cfg);
    if (mismatch) {
      await applyProxy(cfg);
      paintStatus(collect());
    }
  }
}

/* ---------- применение настроек ---------- */

/**
 * Ставим PAC прямо из попапа, не полагаясь на service worker.
 * Так настройки применяются даже если Chrome держит старую копию воркера.
 */
async function applyProxy(cfg) {
  try {
    if (!cfg.enabled) {
      await chrome.proxy.settings.clear({ scope: 'regular' });
      return { active: false, reason: 'disabled' };
    }
    const check = validateSetup(cfg);
    if (!check.ok) {
      await chrome.proxy.settings.clear({ scope: 'regular' });
      return { active: false, reason: 'invalid', error: check.errors.join('; ') };
    }
    const pac = buildPacScript(cfg);
    await chrome.proxy.settings.set({
      value: { mode: 'pac_script', pacScript: { data: pac, mandatory: true } },
      scope: 'regular'
    });
    const n = cfg.sites.length;
    await chrome.action.setBadgeBackgroundColor({ color: '#166534' });
    await chrome.action.setBadgeText({ text: cfg.mode === 'global' ? 'ALL' : String(n) });
    return { active: true, reason: 'ok', sites: n, endpoint: prettyEndpoint(cfg.proxy) };
  } catch (e) {
    return { active: false, reason: 'error', error: (e && e.message) || String(e) };
  }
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
  // сначала даём воркеру отработать, затем финально применяем сами
  await chrome.runtime.sendMessage({ type: 'apply' }).catch(() => null);
  const res = await applyProxy(cfg);
  paintStatus(cfg);

  if (res && res.active) {
    if (!quiet) {
      const endpoint = prettyEndpoint(cfg.proxy);
      const text = cfg.mode === 'global'
        ? 'Готово — весь трафик через ' + endpoint
        : cfg.mode === 'blocklist'
          ? 'Готово — всё через ' + endpoint + ', кроме ' + siteWord(res.sites)
          : 'Готово — ' + siteWord(res.sites) + ' через ' + endpoint;
      showMsg(text, 'ok');
    }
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

const COUNTRY_RU = {
  RU: 'Россия', NL: 'Нидерланды', DE: 'Германия', US: 'США', GB: 'Великобритания',
  TR: 'Турция', KZ: 'Казахстан', UZ: 'Узбекистан', UA: 'Украина', BY: 'Беларусь',
  FR: 'Франция', FI: 'Финляндия', SE: 'Швеция', PL: 'Польша', CH: 'Швейцария',
  SG: 'Сингапур', JP: 'Япония', KR: 'Корея', HK: 'Гонконг', TW: 'Тайвань',
  CA: 'Канада', AE: 'ОАЭ', QA: 'Катар', SA: 'Саудовская Аравия', IL: 'Израиль',
  IN: 'Индия', ID: 'Индонезия', MY: 'Малайзия', TH: 'Таиланд', VN: 'Вьетнам',
  CN: 'Китай', AU: 'Австралия', BR: 'Бразилия', AR: 'Аргентина', MX: 'Мексика',
  CL: 'Чили', ZA: 'ЮАР', EG: 'Египет', IT: 'Италия', ES: 'Испания',
  PT: 'Португалия', CZ: 'Чехия', AT: 'Австрия', BE: 'Бельгия',
  DK: 'Дания', NO: 'Норвегия', IE: 'Ирландия', IS: 'Исландия', LU: 'Люксембург',
  RO: 'Румыния', BG: 'Болгария', RS: 'Сербия', HR: 'Хорватия', SI: 'Словения',
  SK: 'Словакия', HU: 'Венгрия', GR: 'Греция', CY: 'Кипр', LT: 'Литва',
  LV: 'Латвия', EE: 'Эстония', MD: 'Молдова', GE: 'Грузия', AM: 'Армения',
  AZ: 'Азербайджан', KG: 'Киргизия', TJ: 'Таджикистан', TM: 'Туркменистан',
  MN: 'Монголия', PK: 'Пакистан', BD: 'Бангладеш', LK: 'Шри-Ланка', NP: 'Непал'
};

function countryLabel(code, name) {
  const c = String(code || '').trim().toUpperCase();
  if (COUNTRY_RU[c]) return COUNTRY_RU[c] + ' (' + c + ')';
  if (name) return String(name);
  return c || '';
}

function testPac(endpoint) {
  return 'function FindProxyForURL(url, host) { return ' + JSON.stringify(endpoint) + '; }';
}

/** Один запрос в geo-сервис: ipinfo.io, при отказе — ipwho.is. */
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
    if (j && j.ip) {
      return { ok: true, ip: String(j.ip), country: countryLabel(j.country, ''), city: j.city || '', src: 'ipinfo.io' };
    }
  } catch (e) { /* второй сервис */ }

  try {
    const j = await run('https://ipwho.is/', timeout);
    if (j && j.success !== false && j.ip) {
      return { ok: true, ip: String(j.ip), country: countryLabel(j.country_code, j.country), city: j.city || '', src: 'ipwho.is' };
    }
  } catch (e) { /* нет гео */ }

  return { ok: false, error: 'geo-сервисы не ответили' };
}

/**
 * Проверка прокси «как надо»: принудительно гоняем запрос через него,
 * независимо от выбранного режима, и сравниваем с прямым выходом.
 * На время проверки (1–2 с) настройки прокси временно переставляются,
 * после чего возвращаются рабочие.
 */
async function testProxyFull(cfg) {
  const endpoint = proxyEndpoint(cfg.proxy);
  if (!endpoint) return { ok: false, error: 'прокси не задан (адрес/порт)' };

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
    await applyProxy(cfg);
  }

  const same = !!(direct.ok && via.ok && direct.ip && via.ip && direct.ip === via.ip);
  return { ok: !!via.ok, direct: direct, via: via, same: same, ms: Date.now() - started };
}

/* ---------- события ---------- */

/**
 * Проверка, что расширение реально управляет прокси:
 *  - версия service worker'а совпадает с версией попапа (иначе браузер держит старый код);
 *  - chrome.proxy не перехвачен другим расширением/политикой.
 */
/**
 * Сверяет то, что Chrome реально применяет, с тем, что выбрано в попапе.
 * Ловит устаревший PAC (старый service worker после обновления файлов).
 */
async function appliedMismatch(cfg) {
  let s;
  try { s = await chrome.proxy.settings.get({ incognito: false }); } catch (e) { return ''; }
  const value = (s && s.value) || {};
  if (cfg.enabled === false) return '';
  if (value.mode !== 'pac_script') {
    return 'Прокси не применён: Chrome в режиме «' + (value.mode || '?') + '»';
  }
  const pac = (value.pacScript && value.pacScript.data) || '';
  if (pac.indexOf('var MODE = "' + cfg.mode + '"') === -1) {
    return 'Применён устаревший или чужой PAC — перезагрузите расширение: chrome://extensions → ⟳';
  }
  return '';
}

async function checkRuntime() {
  let st = null;
  try { st = await chrome.runtime.sendMessage({ type: 'status' }); } catch (e) { st = null; }
  if (st && st.version && st.version !== MY_VERSION) {
    showMsg('Расширение обновилось не полностью: нажмите ⟳ на chrome://extensions', 'warn');
    return;
  }
  if (st && st.active && st.control && st.control !== 'controlled_by_this_extension') {
    showMsg('Прокси не применяется: настройками управляет ' + controlText(st.control), 'warn');
    return;
  }
  const mismatch = await appliedMismatch(collect());
  if (mismatch) showMsg(mismatch, 'warn');
}

function controlText(control) {
  if (control === 'controlled_by_other_extensions') return 'другое расширение';
  if (control === 'not_controllable') return 'политика браузера или системы';
  if (control === 'controllable_by_this_extension') return 'ничего (не применено)';
  if (control === 'controlled_by_this_extension') return 'это расширение';
  return control || 'неизвестно';
}

document.addEventListener('DOMContentLoaded', () => {
  load().then(checkRuntime);

  document.querySelectorAll('.segment').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.mode === state.mode) return;
      state.mode = normalizeMode(btn.dataset.mode);
      renderMode();
      renderCount();
      showMsg('');

      const cfg = collect();
      const check = validateSetup(cfg);
      if (!check.ok) {
        paintStatus(cfg);
        showMsg(check.errors.join(' · '), 'err');
        return;
      }
      // выбор режима = намерение применить его, поэтому включаем прокси
      $('enabled').checked = true;
      paintStatus(collect());
      save();
    });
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
    const dirStr = res.direct.ok
      ? res.direct.country + (res.direct.city ? ', ' + res.direct.city : '') + ' · ' + res.direct.ip
      : 'не определить';

    if (res.same) {
      showMsg('Прокси отвечает, но exit-IP совпадает с прямым (' + viaStr +
        ') — трафик выходит из той же точки', 'warn');
    } else {
      showMsg('Через прокси: ' + viaStr + ' · напрямую было: ' + dirStr +
        ' · ' + res.ms + ' мс · v' + MY_VERSION, 'ok');
    }
  });

  $('themeBtn').addEventListener('click', () => {
    const next = THEMES[(THEMES.indexOf(state.theme) + 1) % THEMES.length];
    state.theme = next;
    applyTheme();
    chrome.storage.local.set({ theme: next });
  });

  $('sites').addEventListener('input', () => {
    renderCount();
    paintStatus(collect());
  });

  ['scheme', 'host', 'port', 'user', 'pass'].forEach((id) => {
    $(id).addEventListener('input', () => { paintStatus(collect()); updateDirty(); });
    $(id).addEventListener('change', () => { paintStatus(collect()); updateDirty(); });
  });

  // профили прокси
  $('profileSelect').addEventListener('change', (e) => {
    const id = e.target.value;
    closeAction();
    showMsg('');
    if (!id) {
      profileId = '';
      renderProfiles();
      persistProfiles();
      return;
    }
    applyProfile(id);
  });

  $('profileSave').addEventListener('click', () => saveProfileFlow());
  $('profileOk').addEventListener('click', () => commitAction());
  $('profileCancel').addEventListener('click', () => { closeAction(); showMsg(''); });

  $('profileName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitAction(); }
    if (e.key === 'Escape') { e.preventDefault(); closeAction(); }
  });

  $('profileDelete').addEventListener('click', () => {
    const p = profiles.find((x) => x.id === profileId);
    if (!p) return;
    openAction('confirm', 'Удалить профиль «' + p.name + '»?');
  });

  $('profileRename').addEventListener('click', () => {
    if (!profiles.some((x) => x.id === profileId)) return;
    openAction('rename');
  });

  $('fallback').addEventListener('change', () => paintStatus(collect()));

  $('enabled').addEventListener('change', () => {
    paintStatus(collect());
    save({ quiet: true });
  });

  $('save').addEventListener('click', () => save());

  $('importBtn').addEventListener('click', () => $('fileInput').click());

  $('fileInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const incoming = parseListFile(text);
      if (!incoming.length) {
        showMsg('В файле не найдено ни одного домена', 'err');
        return;
      }
      const current = normalizeSites($('sites').value);
      const merged = mergeSites(current, incoming);
      $('sites').value = merged.list.join('\n');
      renderCount();
      paintStatus(collect());
      const skipped = incoming.length - merged.added;
      showMsg(
        'Импорт: в файле ' + siteWord(incoming.length) + ', добавлено ' + merged.added +
        (skipped > 0 ? ', уже было в списке: ' + skipped : ''),
        'ok'
      );
      if ($('enabled').checked) save({ quiet: true });
    } catch (err) {
      showMsg('Не удалось прочитать файл: ' + (err && err.message ? err.message : err), 'err');
    } finally {
      e.target.value = '';
    }
  });

  $('exportBtn').addEventListener('click', exportList);

  $('clear').addEventListener('click', () => {
    $('sites').value = '';
    renderCount();
    paintStatus(collect());
    showMsg('Список очищен — не забудьте применить', 'warn');
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      save();
    }
  });

  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (state.theme === 'auto') applyTheme();
  });
});
