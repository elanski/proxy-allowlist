/*
 * apply-core.js — единая точка применения настроек (общая для попапа, страницы
 * настроек и service worker'а). Что даёт:
 *   - один и тот же код ставки PAC везде, без расхождений;
 *   - пропуск chrome.proxy.settings.set, если PAC не изменился (хэш + фактическая проверка);
 *   - нормализацию конфигурации из storage.
 */

var APPLY_STATE_KEY = 'applyState';

function normalizeOverride(o) {
  if (!o) return null;
  var host = normalizeSite(o.host);
  if (!host) return null;
  var action = o.action === 'direct' ? 'direct' : 'proxy';
  return { host: host, action: action };
}

function normalizeOverrides(list) {
  var out = [];
  var seen = Object.create(null);
  (Array.isArray(list) ? list : []).forEach(function (o) {
    var n = normalizeOverride(o);
    if (n && !seen[n.host]) { seen[n.host] = 1; out.push(n); }
  });
  return out;
}

async function loadConfig() {
  var s = await chrome.storage.local.get(null);
  return {
    enabled: !!s.enabled,
    mode: normalizeMode(s.mode),
    theme: ['auto', 'dark', 'light'].indexOf(s.theme) === -1 ? 'auto' : s.theme,
    proxy: Object.assign({}, DEFAULT_PROXY, s.proxy || {}),
    backup: s.backup && s.backup.host ? Object.assign({}, DEFAULT_PROXY, s.backup) : null,
    sites: normalizeSites(s.sites || []),
    overrides: normalizeOverrides(s.overrides),
    fallbackDirect: !!s.fallbackDirect
  };
}

async function setBadgeSafe(text, color, tabId) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: color, tabId: tabId });
    await chrome.action.setBadgeText({ text: text, tabId: tabId });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ color: '#ffffff', tabId: tabId });
    }
  } catch (e) { /* бейдж не критичен */ }
}

async function applyConfig(cfg, opts) {
  var force = !!(opts && opts.force);
  var now = Date.now();

  try {
    if (!cfg || !cfg.enabled) {
      await chrome.proxy.settings.clear({ scope: 'regular' });
      await chrome.storage.session.set({ [APPLY_STATE_KEY]: { hash: '', at: now, mode: '' } });
      await setBadgeSafe('', '#3f3f46');
      return { applied: false, reason: 'disabled', hash: '' };
    }

    var check = validateSetup(cfg);
    var target = buildTarget(cfg);
    if (!check.ok || !target) {
      await chrome.proxy.settings.clear({ scope: 'regular' });
      return { applied: false, reason: 'invalid', error: check.errors.join('; ') };
    }

    var pac = buildPacScript(cfg);
    var hash = pacHash(pac);

    var st = await chrome.storage.session.get([APPLY_STATE_KEY]);
    var prev = (st && st[APPLY_STATE_KEY]) || {};
    if (!force && prev.hash === hash) {
      var cur = await chrome.proxy.settings.get({ incognito: false });
      var curPac = cur && cur.value && cur.value.pacScript && cur.value.pacScript.data;
      if (cur && cur.value && cur.value.mode === 'pac_script' && curPac === pac) {
        return { applied: false, reason: 'unchanged', skipped: true, hash: hash, control: cur.levelOfControl };
      }
    }

    await chrome.proxy.settings.set({
      value: { mode: 'pac_script', pacScript: { data: pac, mandatory: true } },
      scope: 'regular'
    });

    var after = await chrome.proxy.settings.get({ incognito: false });
    var sites = normalizeSites(cfg.sites || []);
    await chrome.storage.session.set({ [APPLY_STATE_KEY]: { hash: hash, at: now, mode: cfg.mode } });
    await setBadgeSafe(cfg.mode === 'global' ? 'ALL' : String(sites.length), '#166534');

    return {
      applied: true,
      reason: 'ok',
      hash: hash,
      control: after && after.levelOfControl,
      size: pac.length,
      sites: sites.length
    };
  } catch (e) {
    return { applied: false, reason: 'error', error: (e && e.message) || String(e) };
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { APPLY_STATE_KEY: APPLY_STATE_KEY, normalizeOverride: normalizeOverride, normalizeOverrides: normalizeOverrides };
}
