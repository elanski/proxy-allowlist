/*
 * background.js — service worker.
 * Единственная точка применения настроек: PAC по режиму, контекстное меню,
 * горячие клавиши, бейдж активной вкладки, прокси-авторизация.
 */
importScripts('pac-builder.js', 'apply-core.js');

const MY_VERSION = chrome.runtime.getManifest().version;
const MODE_TITLES = {
  allowlist: 'только сайты из списка — через прокси',
  blocklist: 'всё через прокси, кроме сайтов из списка',
  global: 'весь трафик через прокси'
};
const MENU = { proxy: 'pa-proxy-host', direct: 'pa-direct-host', clear: 'pa-clear-host' };

let lastError = '';
let lastAppliedAt = 0;

/* ---------- вспомогательное ---------- */

function plural(n) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return n + ' сайтов';
  if (b === 1) return n + ' сайт';
  if (b >= 2 && b <= 4) return n + ' сайта';
  return n + ' сайтов';
}

function hostFromUrl(url) {
  try {
    return String(new URL(url).hostname || '').toLowerCase().replace(/^www\./, '');
  } catch (e) {
    return '';
  }
}

function titleFor(cfg, endpoint) {
  const n = cfg.sites.length;
  if (cfg.mode === 'global') return 'Proxy Allowlist — весь трафик через ' + endpoint;
  if (cfg.mode === 'blocklist') return 'Proxy Allowlist — всё через ' + endpoint + ', кроме ' + plural(n);
  return 'Proxy Allowlist — ' + plural(n) + ' через ' + endpoint + ', остальное напрямую';
}

async function proxyControl() {
  try {
    const s = await chrome.proxy.settings.get({ incognito: false });
    return s.levelOfControl || '';
  } catch (e) {
    return '';
  }
}

/* ---------- применение ---------- */

async function applyNow(opts) {
  const cfg = await loadConfig();
  lastError = '';
  const res = await applyConfig(cfg, { force: !!(opts && opts.force) });

  if (res.reason === 'invalid' || res.reason === 'error') {
    lastError = res.error || 'не удалось применить настройки';
    await setBadgeSafe('!', '#b91c1c');
    await chrome.action.setTitle({ title: 'Proxy Allowlist — не настроено: ' + lastError });
  } else if (res.reason === 'disabled') {
    await chrome.action.setTitle({ title: 'Proxy Allowlist — выключено (весь трафик напрямую)' });
  } else {
    lastAppliedAt = Date.now();
    await chrome.action.setTitle({ title: titleFor(cfg, buildTarget(cfg)) });
  }

  await chrome.storage.session.set({ lastError: lastError, lastAppliedAt: lastAppliedAt });
  return { ...res, mode: cfg.mode, sites: cfg.sites.length, endpoint: buildTarget(cfg) };
}

async function status() {
  const cfg = await loadConfig();
  const session = await chrome.storage.session.get([APPLY_STATE_KEY, 'lastError', 'lastAppliedAt']);
  const state = session[APPLY_STATE_KEY] || {};
  const check = validateSetup(cfg);

  return {
    active: cfg.enabled && check.ok && !!buildTarget(cfg),
    reason: !cfg.enabled ? 'disabled' : check.ok && buildTarget(cfg) ? 'ok' : 'invalid',
    mode: cfg.mode,
    modeTitle: MODE_TITLES[cfg.mode],
    sites: cfg.sites.length,
    overrides: cfg.overrides.length,
    endpoint: buildTarget(cfg),
    error: check.ok ? '' : check.errors.join('; '),
    hash: state.hash || '',
    appliedAt: state.at || 0,
    lastError: session.lastError || lastError,
    lastAppliedAt: session.lastAppliedAt || lastAppliedAt,
    version: MY_VERSION,
    control: await proxyControl()
  };
}

/* ---------- контекстное меню ---------- */

function rebuildMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU.proxy, title: 'Этот сайт — через прокси', contexts: ['page', 'link', 'selection'] });
    chrome.contextMenus.create({ id: MENU.direct, title: 'Этот сайт — напрямую', contexts: ['page', 'link', 'selection'] });
    chrome.contextMenus.create({ id: MENU.clear, title: 'Убрать правило для сайта', contexts: ['page', 'link', 'selection'] });
  });
}

async function setOverride(host, action) {
  if (!host) return null;
  const cfg = await loadConfig();
  const overrides = cfg.overrides.filter((o) => o.host !== host);
  if (action) overrides.push({ host: host, action: action });
  await chrome.storage.local.set({ overrides: overrides });
  return applyNow({ force: true });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const raw = info.linkUrl || info.pageUrl || (tab && tab.url) || '';
  const host = hostFromUrl(raw);
  if (!host) return;
  if (info.menuItemId === MENU.proxy) await setOverride(host, 'proxy');
  else if (info.menuItemId === MENU.direct) await setOverride(host, 'direct');
  else if (info.menuItemId === MENU.clear) await setOverride(host, null);
});

/* ---------- горячие клавиши ---------- */

chrome.commands.onCommand.addListener(async (command) => {
  const cfg = await loadConfig();

  if (command === 'toggle-enabled') {
    await chrome.storage.local.set({ enabled: !cfg.enabled });
    await applyNow({ force: true });
    return;
  }
  if (command === 'mode-allowlist' || command === 'mode-blocklist' || command === 'mode-global') {
    const mode = command.replace('mode-', '');
    await chrome.storage.local.set({ mode: mode, enabled: true });
    await applyNow({ force: true });
    return;
  }
  if (command === 'add-current-host') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const host = hostFromUrl(tab && tab.url);
    if (host) await setOverride(host, 'proxy');
  }
});

/* ---------- бейдж активной вкладки ---------- */

async function updateTabBadge(tabId, url) {
  if (!tabId) return;
  if (!url || !/^https?:/i.test(url)) {
    await setBadgeSafe('', '#3f3f46', tabId);
    return;
  }
  const cfg = await loadConfig();
  if (!cfg.enabled) {
    await setBadgeSafe('', '#3f3f46', tabId);
    return;
  }
  const d = decide(cfg, hostFromUrl(url));
  await setBadgeSafe(d.action === 'proxy' ? '→' : '', d.action === 'proxy' ? '#166534' : '#3f3f46', tabId);
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await updateTabBadge(tabId, tab.url);
  } catch (e) { /* вкладка могла закрыться */ }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    updateTabBadge(tabId, changeInfo.url || (tab && tab.url));
  }
});

/* ---------- жизненный цикл ---------- */

chrome.runtime.onInstalled.addListener(() => {
  rebuildMenus();
  applyNow({ force: true });
});
chrome.runtime.onStartup.addListener(() => {
  rebuildMenus();
  applyNow({ force: true });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  applyNow();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  if (msg.type === 'apply') {
    applyNow({ force: !!msg.force }).then(sendResponse);
    return true;
  }
  if (msg.type === 'status') {
    status().then(sendResponse);
    return true;
  }
  if (msg.type === 'set-override') {
    setOverride(normalizeSite(msg.host), msg.action === 'direct' ? 'direct' : msg.action === 'proxy' ? 'proxy' : null)
      .then(sendResponse);
    return true;
  }
});

/* ---------- авторизация прокси ---------- */

chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details || !details.isProxy) {
      callback();
      return;
    }
    loadConfig()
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
  setBadgeSafe('!', '#b91c1c');
});

rebuildMenus();
applyNow({ force: true });
