/*
 * background.js — service worker.
 * Ставит PAC-скрипт в chrome.proxy, реагирует на изменения настроек,
 * отдаёт прокси-логин/пароль на 407 от прокси.
 */
importScripts('pac-builder.js');

const DEFAULTS = {
  enabled: false,
  mode: 'allowlist',
  proxy: { scheme: 'http', host: '', port: '', username: '', password: '' },
  sites: [],
  fallbackDirect: false
};

const MODE_TITLES = {
  allowlist: 'только сайты из списка — через прокси',
  blocklist: 'всё через прокси, кроме сайтов из списка',
  global: 'весь трафик через прокси'
};

let lastError = '';
let lastAppliedAt = 0;
const MY_VERSION = chrome.runtime.getManifest().version;

/** Кто реально управляет прокси-настройками браузера. */
async function proxyControl() {
  try {
    const s = await chrome.proxy.settings.get({ incognito: false });
    return s.levelOfControl || '';
  } catch (e) {
    return '';
  }
}

async function readConfig() {
  const stored = await chrome.storage.local.get(null);
  return {
    enabled: !!stored.enabled,
    mode: normalizeMode(stored.mode),
    proxy: Object.assign({}, DEFAULTS.proxy, stored.proxy || {}),
    sites: normalizeSites(stored.sites || []),
    fallbackDirect: !!stored.fallbackDirect
  };
}

async function setBadge(text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: color });
    await chrome.action.setBadgeText({ text: text });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ color: '#ffffff' });
    }
  } catch (e) { /* badge не критичен */ }
}

async function clearProxy() {
  try {
    await chrome.proxy.settings.clear({ scope: 'regular' });
    return true;
  } catch (e) {
    lastError = 'clear: ' + (e && e.message ? e.message : e);
    return false;
  }
}

function plural(n) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return n + ' сайтов';
  if (b === 1) return n + ' сайт';
  if (b >= 2 && b <= 4) return n + ' сайта';
  return n + ' сайтов';
}

/** Заголовок иконки под выбранный режим. */
function titleFor(cfg, endpoint) {
  const n = cfg.sites.length;
  if (cfg.mode === 'global') return 'Proxy Allowlist — весь трафик через ' + endpoint;
  if (cfg.mode === 'blocklist') return 'Proxy Allowlist — всё через ' + endpoint + ', кроме ' + plural(n);
  return 'Proxy Allowlist — ' + plural(n) + ' через ' + endpoint + ', остальное напрямую';
}

async function applyNow() {
  const cfg = await readConfig();
  lastError = '';

  if (!cfg.enabled) {
    await clearProxy();
    await setBadge('', '#3f3f46');
    await chrome.action.setTitle({ title: 'Proxy Allowlist — выключено (весь трафик напрямую)' });
    return { active: false, reason: 'disabled', sites: cfg.sites.length, endpoint: '' };
  }

  const check = validateSetup(cfg);
  const endpoint = proxyEndpoint(cfg.proxy);
  if (!check.ok || !endpoint) {
    await clearProxy();
    lastError = check.errors.join('; ');
    await setBadge('!', '#b45309');
    await chrome.action.setTitle({ title: 'Proxy Allowlist — не настроено: ' + lastError });
    return { active: false, reason: 'invalid', mode: cfg.mode, error: lastError, sites: cfg.sites.length, endpoint: '' };
  }

  try {
    const pac = buildPacScript(cfg);
    await chrome.proxy.settings.set({
      value: {
        mode: 'pac_script',
        pacScript: { data: pac, mandatory: true }
      },
      scope: 'regular'
    });
    lastAppliedAt = Date.now();
    await setBadge(cfg.mode === 'global' ? 'ALL' : String(cfg.sites.length), '#166534');
    await chrome.action.setTitle({ title: titleFor(cfg, endpoint) });
    return {
      active: true,
      reason: 'ok',
      mode: cfg.mode,
      sites: cfg.sites.length,
      endpoint: endpoint,
      control: await proxyControl(),
      version: MY_VERSION
    };
  } catch (e) {
    lastError = 'set: ' + (e && e.message ? e.message : e);
    await setBadge('!', '#b91c1c');
    return { active: false, reason: 'error', mode: cfg.mode, error: lastError, sites: cfg.sites.length, endpoint: endpoint };
  }
}

/** Проверка живости прокси: запрос идёт через текущие настройки chrome.proxy. */
async function testProxy() {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch('https://www.gstatic.com/generate_204', {
      method: 'GET',
      cache: 'no-store',
      redirect: 'manual',
      signal: controller.signal
    });
    return { ok: true, status: res.status, ms: Date.now() - started };
  } catch (e) {
    const msg = e && e.name === 'AbortError'
      ? 'таймаут 9 с — прокси не отвечает'
      : ((e && e.message) || String(e));
    return { ok: false, error: msg, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function status() {
  const cfg = await readConfig();
  let state = { active: false, reason: 'unknown', sites: cfg.sites.length, endpoint: '' };
  if (cfg.enabled) {
    const check = validateConfig(cfg);
    state.endpoint = proxyEndpoint(cfg.proxy);
    if (!check.ok || !state.endpoint) {
      state.reason = 'invalid';
      state.error = check.errors.join('; ');
    } else if (!cfg.sites.length) {
      state.reason = 'empty';
    } else {
      state.reason = 'ok';
      state.active = true;
    }
  } else {
    state.reason = 'disabled';
  }
  state.lastError = lastError;
  state.lastAppliedAt = lastAppliedAt;
  state.version = MY_VERSION;
  state.control = await proxyControl();
  return state;
}

chrome.runtime.onInstalled.addListener(() => { applyNow(); });
chrome.runtime.onStartup.addListener(() => { applyNow(); });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  applyNow();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  if (msg.type === 'apply') {
    applyNow().then(sendResponse);
    return true;
  }
  if (msg.type === 'status') {
    status().then(sendResponse);
    return true;
  }
  if (msg.type === 'test') {
    testProxy().then(sendResponse);
    return true;
  }
});

// Логин/пароль на 407 от прокси (только для isProxy)
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details || !details.isProxy) {
      callback();
      return;
    }
    readConfig()
      .then((cfg) => {
        if (cfg.proxy && cfg.proxy.username) {
          callback({ authCredentials: { username: cfg.proxy.username, password: cfg.proxy.password || '' } });
        } else {
          callback();
        }
      })
      .catch(() => callback());
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking']
);

chrome.proxy.onProxyError.addListener((details) => {
  lastError = 'proxy error: ' + (details && (details.error || details.fatal) ? (details.error || details.fatal) : 'unknown');
  setBadge('!', '#b91c1c');
});

// Первичная установка PAC при активации service worker
applyNow();
