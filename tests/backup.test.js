// Checks for the cloud backup (assets/js/backup.js) against a made-up OneDrive with two accounts. No network, no personal data.
// Run from the repo folder:  node tests/backup.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', 'backup.js'), 'utf8');
const G = 'https://graph.microsoft.com/v1.0', LATEST = 'gowtham_tracker_latest.db';
let n = 0; const ok = m => console.log(++n + ' ok: ' + m), bytes = s => new TextEncoder().encode(s);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

function cloud() {          // accounts "a" (main) and "b" (other), each with its own app folder
  const c = { files: { a: new Map(), b: new Map() }, who: 'a', page: 200, tick: 0, log: [], offline: false, reject: 0, expired: false, urls: [] };
  c.put = (acc, name, text) => { const f = { id: acc + '!' + name, name, text, m: new Date(Date.UTC(2026, 0, 1) + ++c.tick * 1000).toISOString(), tag: 't' + c.tick }; c.files[acc].set(name, f); return f; };
  const item = f => ({ id: f.id, name: f.name, size: f.text.length, lastModifiedDateTime: f.m, eTag: f.tag });
  c.fetch = async (url, o = {}) => {
    url = String(url); if (c.offline) throw new TypeError('Failed to fetch');
    if (url.includes('/oauth2/v2.0/token')) {
      const p = new URLSearchParams(String(o.body)); if (p.get('grant_type') === 'refresh_token' && c.expired) return json({ error: 'invalid_grant' }, 400);
      const acc = (p.get('refresh_token') || p.get('code')).slice(-1); return json({ access_token: 'T' + acc, refresh_token: 'R' + acc, expires_in: 3600 });
    }
    const acc = o.headers.Authorization.slice(-1), F = c.files[acc], at = url.slice(G.length), method = o.method || 'GET'; c.log.push(method + ' ' + at.split('?')[0]);
    if (c.reject > 0) { c.reject--; return json({ error: { message: 'expired' } }, 401); }
    if (at.startsWith('/me/drive/special/approot?')) return json({ name: 'Tracker', parentReference: { driveId: 'DRIVE-' + acc, path: '/drive/root:/Old%20files/Apps' }, createdBy: { user: { email: acc + '@example.com' } } });
    if (at.startsWith('/me/drive/special/approot/children')) {
      const all = [...F.values()].map(item), from = Number(new URL(url).searchParams.get('from') || 0), j = { value: all.slice(from, from + c.page) };
      if (from + c.page < all.length) j['@odata.nextLink'] = `${G}/me/drive/special/approot/children?from=${from + c.page}`;
      return json(j);
    }
    const byName = /approot:\/(.+):\/content$/.exec(at), byId = /items\/([^/]+)/.exec(at);
    if (byName) { const name = decodeURIComponent(byName[1]); if (method === 'PUT') return json(item(c.put(acc, name, Buffer.from(o.body).toString()))); return F.has(name) ? new Response(F.get(name).text) : json({ error: { message: 'none' } }, 404); }
    const f = [...F.values()].find(x => x.id === byId[1]); if (!f) return json({ error: { message: 'none' } }, 404);
    if (method === 'DELETE') { F.delete(f.name); return new Response(null, { status: 204 }); }
    return new Response(f.text);
  };
  return c;
}
function device(c, disk = {}) {          // one browser; "disk" is its localStorage
  const on = {}, win = {
    fetch: c.fetch, crypto, TextEncoder, URL, URLSearchParams, Blob, Response, btoa, setTimeout, clearTimeout, setInterval, clearInterval, console, Date,
    location: { href: 'https://app.test/', origin: 'https://app.test' }, localStorage: { getItem: k => disk[k] ?? null, setItem: (k, v) => { disk[k] = String(v); } },
    addEventListener: (t, f) => (on[t] = on[t] || new Set()).add(f), removeEventListener: (t, f) => on[t] && on[t].delete(f),
    open: u => { c.urls.push(new URL(u).searchParams); setTimeout(() => [...(on.message || [])].forEach(f => f({ origin: 'https://app.test', data: { type: 'tracker-oauth', state: new URL(u).searchParams.get('state'), code: 'C' + c.who } })), 5); return { closed: false }; }
  };
  win.window = win; vm.runInNewContext(SRC, win); const B = win.CloudBackup; B.setClientId('ms', 'id');
  const st = () => JSON.parse(disk.tracker_cloud_v1);
  return { B, st, disk, expire: () => { const s = st(); s.ms.exp = 0; disk.tracker_cloud_v1 = JSON.stringify(s); [...on.storage].forEach(f => f({ key: 'tracker_cloud_v1' })); } };
}
const save = (d, text, o) => d.B.backupNow(() => bytes(text), o);

(async () => {
  let c = cloud(), d = device(c), e;
  await d.B.connect('ms'); assert.strictEqual((await d.B.checkSync('ms')).action, 'empty'); assert.strictEqual(c.files.a.size, 0);
  let s = d.B.status().providers[1]; assert.deepStrictEqual({ ...s.account }, { id: 'drive-a', name: 'a@example.com', folder: '/Old files/Apps/Tracker' });
  ok('connecting uploads nothing, and says which account and folder it is');

  assert.strictEqual((await save(d, 'one')).ms, 'ok'); assert.strictEqual((await d.B.checkSync('ms')).action, 'none');
  d.B.schedule(() => bytes('x'), 1e6); assert.strictEqual((await d.B.checkSync('ms')).action, 'upload'); assert.strictEqual((await save(d, 'two')).ms, 'ok');
  c.put('a', LATEST, 'other device'); assert.strictEqual((await d.B.checkSync('ms')).action, 'load'); assert.strictEqual((await save(d, 'three')).ms, 'conflict'); assert.strictEqual(c.files.a.get(LATEST).text, 'other device');
  ok('a copy of another device is never overwritten');

  c.who = 'b'; c.expired = true; d.expire(); let asked = 0; d.B.setAccountGuard((label, a, b) => { asked++; assert.ok(a.name === 'a@example.com' && b.name === 'b@example.com'); return false; });
  e = await d.B.checkSync('ms', true); assert.ok(e.action === 'signin' && /still belongs to a@example.com/.test(e.error)); assert.strictEqual(asked, 1); assert.strictEqual(d.st().ms.token, 'Ta'); assert.strictEqual(c.files.b.size, 0);
  assert.strictEqual(c.urls.at(-1).get('login_hint'), 'a@example.com'); assert.strictEqual(c.urls.at(-1).get('prompt'), null);
  ok('another account is refused unless the user agrees; the known one is suggested');

  d.B.setAccountGuard(() => true); await d.B.connect('ms', true); assert.strictEqual(c.urls.at(-1).get('prompt'), 'select_account');
  assert.ok(!d.B.hasSynced('ms') && d.B.account('ms').id === 'drive-b'); assert.strictEqual((await d.B.checkSync('ms')).action, 'empty');
  ok('after a switch the marks of the old account are gone');

  for (const [who, synced] of [['a', true], ['b', false]]) {
    c = cloud(); d = device(c); await d.B.connect('ms'); await save(d, 'mine'); c.put('b', LATEST, 'not mine');
    const s0 = d.st(); delete s0.account; d.disk.tracker_cloud_v1 = JSON.stringify(s0); c.who = who; c.expired = true; d.expire();          // state of a device that comes from 8.3
    assert.strictEqual((await d.B.checkSync('ms', true)).action, synced ? 'none' : 'load'); assert.strictEqual(d.B.hasSynced('ms'), synced); assert.strictEqual(d.B.account('ms').id, 'drive-' + who);
  }
  ok('first sign-in after the update: marks are kept for the same account only (else the app asks before it loads)');

  c = cloud(); c.page = 4; for (let i = 0; i < 11; i++) c.put('a', `gowtham_tracker_kept_x_${i}.db`, 'x'); c.put('a', 'other.json', '{}'); d = device(c); await d.B.connect('ms');
  assert.strictEqual((await d.B.list('ms')).length, 11); ok('long lists are read to the last page');

  c = cloud(); for (let i = 1; i <= 16; i++) c.put('a', `gowtham_tracker_2026-01-${String(i).padStart(2, '0')}.db`, 'x'); d = device(c); await d.B.connect('ms'); await save(d, 'one');
  const daily = [...c.files.a.keys()].filter(k => /_\d{4}-\d\d-\d\d\.db$/.test(k)).sort(); assert.strictEqual(daily.length, 14); assert.strictEqual(daily[0], 'gowtham_tracker_2026-01-04.db');
  for (let i = 0; i < 7; i++) { c.put('a', `gowtham_tracker_kept_restore_2026-01-0${i + 1}_10-00-00.db`, 'x'); } await d.B.keepCopy('ms', bytes('k'), 'restore');
  assert.strictEqual([...c.files.a.keys()].filter(k => k.includes('_kept_restore_')).length, 5); ok('14 daily copies and 5 kept copies stay');

  c.reject = 1; assert.strictEqual((await d.B.checkSync('ms')).action, 'none'); ok('a refused token is renewed and the request repeated');
  c.offline = true; d.expire(); assert.strictEqual((await d.B.checkSync('ms')).action, 'offline'); const pops = c.urls.length; await assert.rejects(d.B.list('ms')); assert.strictEqual(c.urls.length, pops); c.offline = false;
  ok('offline is not "sign in again" and opens no sign-in window');

  await assert.rejects(save(d, 'x', { force: true }).then(() => d.B.backupNow(() => { throw new Error('closed'); }, { force: true }))); assert.strictEqual(d.B.status().busy, false); ok('a failed read does not block later backups');

  c.put('a', 'claude_changes.json', '{"v":1}'); await d.B.list('ms'); assert.strictEqual(await d.B.readAppFile('ms', 'claude_changes.json'), '{"v":1}'); assert.strictEqual(await d.B.readAppFile('ms', 'claude_spending.json'), null);
  await d.B.list('ms'); c.log.length = 0; assert.strictEqual(await d.B.readAppFile('ms', 'claude_changes.json'), '{"v":1}'); assert.strictEqual(c.log.length, 0);
  c.put('a', 'claude_changes.json', '{"v":2}'); await d.B.list('ms'); assert.strictEqual(await d.B.readAppFile('ms', 'claude_changes.json'), '{"v":2}'); await assert.rejects(d.B.readAppFile('ms', LATEST));
  ok('inbox files are downloaded only when they changed');
  console.log('ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
