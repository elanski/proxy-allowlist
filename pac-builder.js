/*
 * pac-builder.js — вся арифметика маршрутизации.
 * Чистые функции без chrome.* API, поэтому файл грузится и в service worker
 * (importScripts), и в popup (<script>), и в Node-тестах (см. test/pac.test.js).
 */

var DEFAULT_PROXY = { scheme: 'http', host: '', port: '', username: '', password: '' };

/** "https://WWW.Example.com/path?a=1" -> "www.example.com" */
function normalizeSite(raw) {
  if (raw == null) return '';
  var s = String(raw).trim().toLowerCase();
  if (!s || s.charAt(0) === '#' || s.charAt(0) === '/') return '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // схема
  s = s.split('#')[0].split('?')[0];
  if (s.indexOf('/') !== -1) s = s.split('/')[0]; // путь
  if (s.indexOf('@') !== -1) s = s.split('@').pop(); // user:pass@
  s = s.replace(/:\d+$/, ''); // :порт
  s = s.replace(/^\.+/, '').replace(/\.+$/, ''); // точки по краям
  s = s.replace(/\s+/g, '');
  if (!s) return '';
  if (s === '*') return '*';
  if (!/^[a-z0-9*._-]+$/.test(s)) return '';
  return s;
}

/** Массив строк (или строка) -> уникальный массив валидных паттернов */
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

/** "socks5 1.2.3.4 1080" -> "SOCKS5 1.2.3.4:1080" */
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

/** Проверка настроек: {ok:boolean, errors:[...]} */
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

/**
 * Режимы работы:
 *   allowlist — через прокси только сайты из списка (по умолчанию)
 *   blocklist — через прокси всё, кроме сайтов из списка (как в Proxy Switcher)
 *   global    — через прокси всё, список не используется
 */
var MODES = ['allowlist', 'blocklist', 'global'];

function normalizeMode(mode) {
  var m = String(mode || '').toLowerCase();
  return MODES.indexOf(m) === -1 ? 'allowlist' : m;
}

/** Нужен ли список сайтов в этом режиме. */
function needsSites(mode) {
  return normalizeMode(mode) !== 'global';
}

/** Полная проверка настроек: прокси + наличие списка там, где он обязателен. */
function validateSetup(cfg) {
  var check = validateConfig(cfg);
  var mode = normalizeMode(cfg && cfg.mode);
  if (mode !== 'global' && !normalizeSites((cfg && cfg.sites) || []).length) {
    check.errors.push(mode === 'blocklist' ? 'Список исключений пуст' : 'Список сайтов пуст');
  }
  check.ok = check.errors.length === 0;
  return check;
}

/**
 * PAC-скрипт под выбранный режим.
 * mandatory:true при установке означает "если PAC сломан — сети нет",
 * то есть трафик не утечёт в обход правил.
 */
function buildPacScript(cfg) {
  var c = cfg || {};
  var mode = normalizeMode(c.mode);
  var endpoint = proxyEndpoint(c.proxy || {});
  if (!endpoint) throw new Error('invalid proxy settings');
  var target = endpoint + (c.fallbackDirect ? '; DIRECT' : '');
  var sites = normalizeSites(c.sites || []);

  if (mode === 'global') {
    return [
      'var PROXY_TARGET = ' + JSON.stringify(target) + ';',
      'var MODE = "global";',
      '',
      'function FindProxyForURL(url, host) {',
      '  return PROXY_TARGET;',
      '}',
      ''
    ].join('\n');
  }

  var lines = [
    'var PROXY_TARGET = ' + JSON.stringify(target) + ';',
    'var SITE_PATTERNS = ' + JSON.stringify(sites) + ';',
    'var MODE = ' + JSON.stringify(mode) + ';',
    '',
    'function FindProxyForURL(url, host) {',
    '  host = String(host || "").toLowerCase();',
    '  var listed = false;',
    '  if (host) {',
    '    for (var i = 0; i < SITE_PATTERNS.length; i++) {',
    '      if (hostMatches(host, SITE_PATTERNS[i])) { listed = true; break; }',
    '    }',
    '  }',
    '  if (MODE === "blocklist") return listed ? "DIRECT" : PROXY_TARGET;',
    '  return listed ? PROXY_TARGET : "DIRECT";',
    '}',
    '',
    'function hostMatches(host, pattern) {',
    '  if (!pattern) return false;',
    '  if (pattern === "*") return true;',
    '  var star = pattern.indexOf("*") !== -1;',
    '  if (!star) return host === pattern || endsWithDot(host, pattern);',
    '  if (pattern.substring(0, 2) === "*.") {',
    '    var base = pattern.substring(2);',
    '    return host === base || endsWithDot(host, base);',
    '  }',
    '  return shExpMatch(host, pattern);',
    '}',
    '',
    'function endsWithDot(host, base) {',
    '  return host.length > base.length + 1 &&',
    '         host.substring(host.length - base.length - 1) === "." + base;',
    '}',
    ''
  ];
  return lines.join('\n');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normalizeSite: normalizeSite,
    normalizeSites: normalizeSites,
    proxyEndpoint: proxyEndpoint,
    validateConfig: validateConfig,
    validateSetup: validateSetup,
    normalizeMode: normalizeMode,
    needsSites: needsSites,
    MODES: MODES,
    buildPacScript: buildPacScript,
    DEFAULT_PROXY: DEFAULT_PROXY
  };
}
