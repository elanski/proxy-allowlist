/*
 * Проверка логики маршрутизации: PAC-скрипт реально исполняется в vm
 * с заглушкой shExpMatch и проверяется, кто идёт через прокси, а кто напрямую.
 * Запуск: node test/pac.test.js
 */
const vm = require('node:vm');
const assert = require('node:assert');
const path = require('node:path');
const pb = require(path.join(__dirname, '..', 'pac-builder.js'));

function shExpMatch(str, pattern) {
  const re = '^' + String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*') + '$';
  return new RegExp(re, 'i').test(str);
}

function makePac(cfg) {
  const script = pb.buildPacScript(cfg);
  const ctx = { shExpMatch, result: null };
  vm.createContext(ctx);
  vm.runInContext(script, ctx, { filename: 'proxy.pac' });
  ctx.query = (url, host) => vm.runInContext('FindProxyForURL', ctx)(url, host);
  return ctx;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('домен и поддомены через прокси, остальное DIRECT', () => {
  const pac = makePac({ proxy: { scheme: 'socks5', host: '1.2.3.4', port: '1080' }, sites: ['example.com'] });
  assert.strictEqual(pac.query('https://example.com/', 'example.com'), 'SOCKS5 1.2.3.4:1080');
  assert.strictEqual(pac.query('https://api.example.com/x', 'api.example.com'), 'SOCKS5 1.2.3.4:1080');
  assert.strictEqual(pac.query('https://a.b.example.com/', 'a.b.example.com'), 'SOCKS5 1.2.3.4:1080');
  assert.strictEqual(pac.query('https://google.com/', 'google.com'), 'DIRECT');
  // не должен матчить соседний домен с тем же суффиксом
  assert.strictEqual(pac.query('https://notexample.com/', 'notexample.com'), 'DIRECT');
  assert.strictEqual(pac.query('https://example.com.evil.io/', 'example.com.evil.io'), 'DIRECT');
});

test('*.example.com — поддомены, но не сам apex', () => {
  const pac = makePac({ proxy: { scheme: 'http', host: 'proxy.local', port: '3128' }, sites: ['*.example.com'] });
  assert.strictEqual(pac.query('https://a.example.com/', 'a.example.com'), 'PROXY proxy.local:3128');
  assert.strictEqual(pac.query('https://example.com/', 'example.com'), 'PROXY proxy.local:3128');
  assert.strictEqual(pac.query('https://other.com/', 'other.com'), 'DIRECT');
});

test('схемы: HTTPS, SOCKS4, HTTP дают правильный тип', () => {
  const mk = (scheme) => makePac({ proxy: { scheme, host: 'h', port: '1' }, sites: ['a.io'] }).query('', 'a.io');
  assert.strictEqual(mk('http'), 'PROXY h:1');
  assert.strictEqual(mk('https'), 'HTTPS h:1');
  assert.strictEqual(mk('socks4'), 'SOCKS h:1');
  assert.strictEqual(mk('socks5'), 'SOCKS5 h:1');
});

test('шум в вводе нормализуется (URL, пробелы, порт, заглавные)', () => {
  assert.deepStrictEqual(
    pb.normalizeSites(['  HTTPS://WWW.Example.COM/path?q=1 ', '', '# коммент', 'example.com:8443', 'a.io, b.io']),
    ['www.example.com', 'example.com', 'a.io', 'b.io']
  );
});

test('пустой список -> всё DIRECT', () => {
  const pac = makePac({ proxy: { scheme: 'socks5', host: '1.2.3.4', port: '1080' }, sites: [] });
  assert.strictEqual(pac.query('https://anything.com/', 'anything.com'), 'DIRECT');
});

test('fallbackDirect добавляет ; DIRECT, по умолчанию его нет', () => {
  const on = makePac({ proxy: { scheme: 'http', host: 'h', port: '9' }, sites: ['a.io'], fallbackDirect: true });
  assert.strictEqual(on.query('', 'a.io'), 'PROXY h:9; DIRECT');
  const off = makePac({ proxy: { scheme: 'http', host: 'h', port: '9' }, sites: ['a.io'] });
  assert.strictEqual(off.query('', 'a.io'), 'PROXY h:9');
});

test('валидация настроек ловит пустой хост/плохой порт', () => {
  assert.strictEqual(pb.validateConfig({ proxy: { host: '', port: '' } }).ok, false);
  assert.strictEqual(pb.validateConfig({ proxy: { host: 'h', port: '0' } }).ok, false);
  assert.strictEqual(pb.validateConfig({ proxy: { host: 'h', port: '70000' } }).ok, false);
  assert.strictEqual(pb.validateConfig({ proxy: { host: 'h', port: '1080' } }).ok, true);
  assert.strictEqual(pb.proxyEndpoint({ scheme: 'socks5', host: 'h', port: 'abc' }), '');
});

test('PAC не бросает исключение при сборке и синтаксически валиден', () => {
  const script = pb.buildPacScript({ proxy: { scheme: 'socks5', host: 'h', port: '1' }, sites: ['a.io'] });
  assert.doesNotThrow(() => new vm.Script(script));
  assert.throws(() => pb.buildPacScript({ proxy: { host: '', port: '' } }));
});

test('режим blocklist: перечисленные сайты идут напрямую, остальное через прокси', () => {
  const pac = makePac({ mode: 'blocklist', proxy: { scheme: 'socks5', host: '1.2.3.4', port: '1080' }, sites: ['example.com'] });
  assert.strictEqual(pac.query('https://example.com/', 'example.com'), 'DIRECT');
  assert.strictEqual(pac.query('https://api.example.com/', 'api.example.com'), 'DIRECT');
  assert.strictEqual(pac.query('https://google.com/', 'google.com'), 'SOCKS5 1.2.3.4:1080');
  assert.strictEqual(pac.query('https://notexample.com/', 'notexample.com'), 'SOCKS5 1.2.3.4:1080');
});

test('режим global: всё через прокси, список не участвует', () => {
  const pac = makePac({ mode: 'global', proxy: { scheme: 'http', host: 'h', port: '3128' }, sites: ['example.com'] });
  assert.strictEqual(pac.query('', 'example.com'), 'PROXY h:3128');
  assert.strictEqual(pac.query('', 'anything.io'), 'PROXY h:3128');
  assert.strictEqual(pac.query('', ''), 'PROXY h:3128');
  const script = pb.buildPacScript({ mode: 'global', proxy: { scheme: 'http', host: 'h', port: '3128' } });
  assert.ok(!script.includes('SITE_PATTERNS'), 'в global PAC не должно быть списка сайтов');
});

test('fallbackDirect работает во всех режимах', () => {
  const bl = makePac({ mode: 'blocklist', proxy: { scheme: 'http', host: 'h', port: '9' }, sites: ['a.io'], fallbackDirect: true });
  assert.strictEqual(bl.query('', 'b.io'), 'PROXY h:9; DIRECT');
  const gl = makePac({ mode: 'global', proxy: { scheme: 'http', host: 'h', port: '9' }, fallbackDirect: true });
  assert.strictEqual(gl.query('', 'b.io'), 'PROXY h:9; DIRECT');
});

test('normalizeMode: мусор и undefined дают allowlist', () => {
  assert.strictEqual(pb.normalizeMode(undefined), 'allowlist');
  assert.strictEqual(pb.normalizeMode('GLOBAL'), 'global');
  assert.strictEqual(pb.normalizeMode('nonsense'), 'allowlist');
  assert.strictEqual(pb.needsSites('global'), false);
  assert.strictEqual(pb.needsSites('blocklist'), true);
});

test('validateSetup: список обязателен везде, кроме global', () => {
  const proxy = { scheme: 'socks5', host: 'h', port: '1080' };
  assert.strictEqual(pb.validateSetup({ mode: 'allowlist', proxy, sites: [] }).ok, false);
  assert.strictEqual(pb.validateSetup({ mode: 'blocklist', proxy, sites: [] }).ok, false);
  assert.strictEqual(pb.validateSetup({ mode: 'global', proxy, sites: [] }).ok, true);
  assert.strictEqual(pb.validateSetup({ mode: 'allowlist', proxy, sites: ['a.io'] }).ok, true);
});

test('оверрайды важнее режима и списка', () => {
  const cfg = {
    mode: 'allowlist',
    proxy: { scheme: 'socks5', host: 'p', port: '1' },
    sites: ['a.com'],
    overrides: [{ host: 'b.com', action: 'proxy' }, { host: 'a.com', action: 'direct' }]
  };
  const pac = makePac(cfg);
  assert.strictEqual(pac.query('', 'b.com'), 'SOCKS5 p:1', 'оверрайд proxy поднимает сайт над режимом');
  assert.strictEqual(pac.query('', 'sub.b.com'), 'SOCKS5 p:1');
  assert.strictEqual(pac.query('', 'a.com'), 'DIRECT', 'оверрайд direct сильнее списка');
});

test('резервный прокси добавляется в цепочку', () => {
  const cfg = {
    mode: 'allowlist',
    proxy: { scheme: 'socks5', host: '1.1.1.1', port: '1080' },
    backup: { scheme: 'http', host: '2.2.2.2', port: '3128' },
    sites: ['a.com']
  };
  const pac = makePac(cfg);
  assert.strictEqual(pac.query('', 'a.com'), 'SOCKS5 1.1.1.1:1080; PROXY 2.2.2.2:3128');
});

test('локальная сеть всегда напрямую, даже в режиме «всё»', () => {
  const pac = makePac({ mode: 'global', proxy: { scheme: 'socks5', host: 'p', port: '1' } });
  ['localhost', '127.0.0.1', '192.168.1.10', '10.0.0.5', '172.20.3.4', 'nas', 'printer.local']
    .forEach((h) => assert.strictEqual(pac.query('', h), 'DIRECT', h + ' должен идти напрямую'));
  assert.strictEqual(pac.query('', 'example.com'), 'SOCKS5 p:1');
});

test('нестандартные схемы не проксируются', () => {
  const pac = makePac({ mode: 'global', proxy: { scheme: 'socks5', host: 'p', port: '1' } });
  assert.strictEqual(pac.query('chrome-extension://abcdef/popup.html', 'abcdef'), 'DIRECT');
  assert.strictEqual(pac.query('data:text/html,hi', ''), 'DIRECT');
  assert.strictEqual(pac.query('https://example.com/', 'example.com'), 'SOCKS5 p:1');
});

test('decide() совпадает с PAC по смыслу', () => {
  const cfg = {
    mode: 'blocklist',
    proxy: { scheme: 'http', host: 'p', port: '3128' },
    sites: ['ok.com'],
    overrides: [{ host: 'force.com', action: 'proxy' }]
  };
  assert.strictEqual(pb.decide(cfg, 'ok.com').action, 'direct');
  assert.strictEqual(pb.decide(cfg, 'force.com').action, 'proxy');
  assert.strictEqual(pb.decide(cfg, 'other.com').action, 'proxy');
  assert.strictEqual(pb.decide(cfg, 'localhost').action, 'direct');

  const pac = makePac(cfg);
  ['ok.com', 'force.com', 'other.com', 'localhost', 'sub.other.com'].forEach((h) => {
    const expected = pb.decide(cfg, h).action === 'proxy' ? 'PROXY p:3128' : 'DIRECT';
    assert.strictEqual(pac.query('https://' + h + '/', h), expected, h);
  });
});

test('быстрый матчинг эквивалентен перебору правил', () => {
  const sites = ['a.com', '*.b.org', 'deep.sub.c.net', 'x.io', 'pre*suf.ru'];
  const cfg = { mode: 'allowlist', proxy: { scheme: 'http', host: 'p', port: '1' }, sites: sites };
  const pac = makePac(cfg);
  const hosts = ['a.com', 'q.a.com', 'b.org', 'w.b.org', 'deep.sub.c.net', 'other.sub.c.net',
    'x.io', 'y.x.io', 'premid-suf.ru', 'nomatch.dev', 'a.com.evil.io'];

  hosts.forEach((h) => {
    const listed = sites.some((p) => pb.matchPattern(h, p));
    const expected = listed ? 'PROXY p:1' : 'DIRECT';
    assert.strictEqual(pac.query('https://' + h + '/', h), expected, h);
  });
});

test('pacHash стабилен и различает изменения', () => {
  const a = pb.buildPacScript({ mode: 'allowlist', proxy: { scheme: 'http', host: 'h', port: '1' }, sites: ['a.com'] });
  const b = pb.buildPacScript({ mode: 'allowlist', proxy: { scheme: 'http', host: 'h', port: '1' }, sites: ['a.com'] });
  const c = pb.buildPacScript({ mode: 'allowlist', proxy: { scheme: 'http', host: 'h', port: '1' }, sites: ['b.com'] });
  assert.strictEqual(pb.pacHash(a), pb.pacHash(b));
  assert.notStrictEqual(pb.pacHash(a), pb.pacHash(c));
  assert.strictEqual(pb.pacHash(a).length, 8);
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log('  ok   ' + name);
  } catch (e) {
    failed++;
    console.log('  FAIL ' + name + '\n       ' + (e && e.message));
  }
}
console.log(failed ? `\n${failed} из ${tests.length} провалено` : `\nвсе ${tests.length} проверок прошли`);
process.exit(failed ? 1 : 0);
