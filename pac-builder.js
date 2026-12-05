/*
 * pac-builder.js — вся логика маршрутизации. Чистые функции без chrome.* API.
 * Грузится в service worker (importScripts), в попап и на страницу настроек (<script>),
 * и в Node-тестах (module.exports).
 *
 * Режимы: allowlist (прокси только для списка) / blocklist (прокси для всего, кроме списка) /
 * global (прокси для всего, список не используется).
 *
 * Идеи, взятые из SwitchyOmega/ZeroOmega и Windscribe MV3:
 *  - оверрайды на конкретный хост важнее режима и списка (аналог их «условий»);
 *  - локальная сеть и простые имена хостов всегда напрямую (LAN/служебные адреса);
 *  - PAC отдаёт DIRECT для нестандартных схем (chrome-extension://, data: и т.п.);
 *  - цепочка «основной прокси; резервный прокси; DIRECT» — Chrome берёт по порядку;
 *  - сопоставление по суффиксам через объект, а не перебор массива правил.
 */

var DEFAULT_PROXY = { scheme: 'socks5', host: '', port: '', username: '', password: '' };
var MODES = ['allowlist', 'blocklist', 'global'];

/* ---------- нормализация ---------- */

function normalizeMode(mode) {
  var m = String(mode || '').toLowerCase();
  return MODES.indexOf(m) === -1 ? 'allowlist' : m;
}

function needsSites(mode) {
  return normalizeMode(mode) !== 'global';
}

/** "https://WWW.Example.com/path?a=1" -> "www.example.com" */
function normalizeSite(raw) {
  if (raw == null) return '';
  var s = String(raw).trim().toLowerCase();
  if (!s || s.charAt(0) === '#' || s.charAt(0) === '/') return '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.split('#')[0].split('?')[0];
  if (s.indexOf('/') !== -1) s = s.split('/')[0];
  if (s.indexOf('@') !== -1) s = s.split('@').pop();
  s = s.replace(/:\d+$/, '');
  s = s.replace(/^\.+/, '').replace(/\.+$/, '');
  s = s.replace(/\s+/g, '');
  if (!s) return '';
  if (s === '*') return '*';
  if (!/^[a-z0-9*._-]+$/.test(s)) return '';
  return s;
}

function normalizeSites(list) {
  var out = [];
  var seen = Object.create(null);
  var arr = Array.isArray(list) ? list : [list];
  for (var i = 0; i < arr.length; i++) {
    var parts = String(arr[i] == null ? '' : arr[i]).split(/[\n,;\s]+/);
    for (var j = 0; j < parts.length; j++) {
      var s = normalizeSite(parts[j]);
      if (s && !seen[s]) { seen[s] = 1; out.push(s); }
    }
  }
  return out;
}

/** Паттерн -> {type:'suffix'|'wild'|'all', base?, pattern?} */
function parseRule(pattern) {
  var p = normalizeSite(pattern);
  if (!p) return null;
  if (p === '*') return { type: 'all' };
  if (p.indexOf('*.') === 0) p = p.slice(2);
  if (p.indexOf('*') !== -1) return { type: 'wild', pattern: p };
  return { type: 'suffix', base: p };
}

function endsWithDot(host, base) {
  return host.length > base.length + 1 &&
    host.substring(host.length - base.length - 1) === '.' + base;
}

function shExpMatch(str, pattern) {
  var re = '^' + String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*') + '$';
  return new RegExp(re, 'i').test(str);
}

/** Хост подходит под паттерн — та же семантика, что в PAC. */
function matchPattern(host, pattern) {
  var r = parseRule(pattern);
  if (!r) return false;
  var h = String(host || '').toLowerCase();
  if (r.type === 'all') return true;
  if (r.type === 'suffix') return h === r.base || endsWithDot(h, r.base);
  if (r.type === 'wild') return shExpMatch(h, r.pattern);
  return false;
}

/* ---------- локальная сеть и служебные хосты ---------- */

function isLocalHost(host) {
  var h = String(host || '').toLowerCase();
  if (!h) return false;
  if (h === 'localhost' || h === 'localhost.localdomain' || h === '::1') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/\.local$/.test(h) || /\.lan$/.test(h) || /\.home$/.test(h)) return true;
  if (h.indexOf('.') === -1) return true; // простое имя хоста (интранет)
  return false;
}

/* ---------- прокси ---------- */

function proxyEndpoint(proxy) {
  var p = proxy || {};
  var scheme = String(p.scheme || 'http').toLowerCase();
  var host = String(p.host || '').trim().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/\/.*$/, '');
  var port = String(p.port || '').trim();
  if (!host || !port || !/^\d+$/.test(port) || +port < 1 || +port > 65535) return '';
  var type = 'PROXY';
  if (scheme === 'socks5') type = 'SOCKS5';
  else if (scheme === 'socks4') type = 'SOCKS';
  else if (scheme === 'https') type = 'HTTPS';
  return type + ' ' + host + ':' + port;
}

/** Цепочка: основной прокси, резервный, при желании DIRECT. */
function buildTarget(cfg) {
  var c = cfg || {};
  var chain = [];
  var primary = proxyEndpoint(c.proxy || {});
  if (!primary) return '';
  chain.push(primary);
  var backup = c.backup ? proxyEndpoint(c.backup) : '';
  if (backup && backup !== primary) chain.push(backup);
  if (c.fallbackDirect) chain.push('DIRECT');
  return chain.join('; ');
}

/* ---------- валидация ---------- */

function validateConfig(cfg) {
  var errors = [];
  var p = (cfg && cfg.proxy) || {};
  if (!String(p.host || '').trim()) errors.push('Не указан адрес прокси');
  var port = String(p.port || '').trim();
  if (!port) errors.push('Не указан порт прокси');
  else if (!/^\d+$/.test(port) || +port < 1 || +port > 65535) errors.push('Порт должен быть числом 1-65535');
  if (p.username && !String(p.password || '').length) errors.push('Указан логин без пароля');
  return { ok: errors.length === 0, errors: errors };
}

function validateSetup(cfg) {
  var check = validateConfig(cfg);
  var mode = normalizeMode(cfg && cfg.mode);
  if (mode !== 'global' && !normalizeSites((cfg && cfg.sites) || []).length) {
    check.errors.push(mode === 'blocklist' ? 'Список исключений пуст' : 'Список сайтов пуст');
  }
  check.ok = check.errors.length === 0;
  return check;
}

/* ---------- решение для одного хоста (для UI) ---------- */

function decide(cfg, host) {
  var c = cfg || {};
  var mode = normalizeMode(c.mode);
  var h = String(host || '').toLowerCase();
  var siteAction = mode === 'blocklist' ? 'direct' : 'proxy';

  var overrides = Array.isArray(c.overrides) ? c.overrides : [];
  for (var i = 0; i < overrides.length; i++) {
    var o = overrides[i];
    if (o && o.host && matchPattern(h, o.host)) {
      return { action: o.action === 'direct' ? 'direct' : 'proxy', reason: 'оверрайд: ' + o.host };
    }
  }

  if (mode !== 'global') {
    var sites = normalizeSites(c.sites || []);
    for (var j = 0; j < sites.length; j++) {
      if (matchPattern(h, sites[j])) {
        return { action: siteAction, reason: (mode === 'blocklist' ? 'исключение: ' : 'сайт: ') + sites[j] };
      }
    }
  }

  if (isLocalHost(h)) return { action: 'direct', reason: 'локальный хост' };

  return {
    action: mode === 'allowlist' ? 'direct' : 'proxy',
    reason: mode === 'allowlist' ? 'не в списке' : mode === 'blocklist' ? 'нет в исключениях' : 'режим «всё»'
  };
}

/* ---------- сборка PAC ---------- */

function buildPacScript(cfg) {
  var c = cfg || {};
  var mode = normalizeMode(c.mode);
  var target = buildTarget(c);
  if (!target) throw new Error('invalid proxy settings');

  var suffix = Object.create(null);
  var wild = [];
  var allAction = '';

  function addRule(pattern, action) {
    var r = parseRule(pattern);
    if (!r) return;
    if (r.type === 'all') allAction = action;
    else if (r.type === 'wild') wild.push([r.pattern, action]);
    else suffix[r.base] = action;
  }

  var siteAction = mode === 'blocklist' ? 'direct' : 'proxy';
  if (mode !== 'global') {
    normalizeSites(c.sites || []).forEach(function (s) { addRule(s, siteAction); });
  }
  (Array.isArray(c.overrides) ? c.overrides : []).forEach(function (o) {
    if (o && o.host) addRule(o.host, o.action === 'direct' ? 'direct' : 'proxy');
  });

  var def = mode === 'allowlist' ? 'direct' : 'proxy';

  var lines = [
    'var PROXY_TARGET = ' + JSON.stringify(target) + ';',
    'var MODE = ' + JSON.stringify(mode) + ';',
    'var DEFAULT_ACTION = ' + JSON.stringify(def) + ';',
    'var ALL_ACTION = ' + JSON.stringify(allAction) + ';',
    'var RULES = ' + JSON.stringify(suffix) + ';',
    'var WILD = ' + JSON.stringify(wild) + ';',
    'var PROXY_SCHEMES = /^(https?|ftp|wss?):/i;',
    '',
    'function ruleFor(host) {',
    '  if (ALL_ACTION) return ALL_ACTION;',
    '  var key = host;',
    '  while (key) {',
    '    if (Object.prototype.hasOwnProperty.call(RULES, key)) return RULES[key];',
    '    var dot = key.indexOf(".");',
    '    if (dot === -1) break;',
    '    key = key.substring(dot + 1);',
    '  }',
    '  for (var i = 0; i < WILD.length; i++) {',
    '    if (shExpMatch(host, WILD[i][0])) return WILD[i][1];',
    '  }',
    '  return null;',
    '}',
    '',
    'function isLocalHost(host) {',
    '  if (!host) return false;',
    '  if (host === "localhost" || host === "localhost.localdomain" || host === "::1") return true;',
    '  if (/^127\\./.test(host) || /^10\\./.test(host) || /^192\\.168\\./.test(host)) return true;',
    '  if (/^172\\.(1[6-9]|2\\d|3[01])\\./.test(host)) return true;',
    '  if (/^169\\.254\\./.test(host)) return true;',
    '  if (/\\.local$/.test(host) || /\\.lan$/.test(host) || /\\.home$/.test(host)) return true;',
    '  return host.indexOf(".") === -1;',
    '}',
    '',
    'function FindProxyForURL(url, host) {',
    '  host = String(host || "").toLowerCase();',
    '  if (url && !PROXY_SCHEMES.test(String(url))) return "DIRECT";',
    '  var action = host ? ruleFor(host) : null;',
    '  if (!action && host && isLocalHost(host)) action = "direct";',
    '  if (!action) action = DEFAULT_ACTION;',
    '  return action === "proxy" ? PROXY_TARGET : "DIRECT";',
    '}',
    '',
    'function shExpMatch(str, pattern) {',
    '  var re = "^" + String(pattern).replace(/[.+^${}()|[\\]\\\\]/g, "\\\\$&").replace(/\\*/g, ".*") + "$";',
    '  return new RegExp(re, "i").test(str);',
    '}',
    ''
  ];
  return lines.join('\n');
}

/** Быстрый 32-битный хэш (FNV-1a): не переустанавливаем одинаковый PAC. */
function pacHash(str) {
  var h = 0x811c9dc5;
  var s = String(str);
  for (var i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return ('0000000' + h.toString(16)).slice(-8);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DEFAULT_PROXY: DEFAULT_PROXY,
    MODES: MODES,
    normalizeMode: normalizeMode,
    needsSites: needsSites,
    normalizeSite: normalizeSite,
    normalizeSites: normalizeSites,
    parseRule: parseRule,
    matchPattern: matchPattern,
    isLocalHost: isLocalHost,
    proxyEndpoint: proxyEndpoint,
    buildTarget: buildTarget,
    validateConfig: validateConfig,
    validateSetup: validateSetup,
    decide: decide,
    buildPacScript: buildPacScript,
    pacHash: pacHash,
    shExpMatch: shExpMatch
  };
}
