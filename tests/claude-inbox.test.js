// Checks for the Claude changes inbox (CLAUDE_CHANGES.md). Run from the repo folder:  node tests/claude-inbox.test.js
// Uses the bundled sql.js and core.js only, with made-up rows (no personal data).
const fs = require('fs'), path = require('path'), assert = require('assert');
const JS = path.join(__dirname, '..', 'assets', 'js');
const C = require(path.join(JS, 'core.js')), initSqlJs = require(path.join(JS, 'sql-wasm.js'));
const TODAY = '2026-12-18', AT = '2026-12-18T10:00:00Z';
const ROWS = [
  { id: 1, title: 'Renew passport', kind: 'Task', eventDate: '2026-12-10', repeatUnit: 'None', repeatEvery: 1, notes: 'photos', priority: 0 },
  { id: 2, title: 'Check investments', kind: 'Task', eventDate: '2026-01-15', repeatUnit: 'Month', repeatEvery: 1, notes: '', priority: 1 },
  { id: 3, title: 'Gift ideas', kind: 'Note', eventDate: '', repeatUnit: 'None', repeatEvery: 1, notes: 'book', priority: 0 },
  { id: 5, title: 'Team dinner', kind: 'Event', eventDate: '2026-12-24', repeatUnit: 'None', repeatEvery: 1, notes: '', priority: 0 }
];
let n = 0; const ok = m => console.log(++n + ' ok: ' + m);
(async () => {
  global.window = global; require(path.join(JS, 'sql-wasm-binary.js'));
  const SQL = await initSqlJs({ wasmBinary: Buffer.from(global.SQL_WASM_BASE64, 'base64') });
  const fresh = () => { const db = new SQL.Database(); C.ensureSchema(db); ROWS.forEach(r => db.run(C.INS('events'), C.dbValues('events', { endDate: '', doneDate: '', ...r }))); return db; };
  const ev = (db, id) => C.rowsOf(db, `SELECT * FROM events WHERE id = ${id}`)[0];
  const all = db => JSON.stringify(C.rowsOf(db, 'SELECT * FROM events ORDER BY id'));
  const doc = ch => JSON.stringify({ format: 1, changes: ch });

  assert.ok(C.parseInbox(null).missing); assert.deepStrictEqual(C.parseInbox(' ').changes, []);
  ['{bad', '[]', '{"format":2,"changes":[]}', '{"format":1}', doc([{ id: 'a' }, { id: 'a' }]), doc([{ id: 'no spaces' }]), doc([{}]), doc([1])]
    .forEach(t => assert.ok(C.parseInbox(t).error, 'should reject: ' + t));
  ok('whole-file checks');

  const db = fresh();
  const changes = [
    { id: 'a1', op: 'add', table: 'events', fields: { title: 'Book exam', kind: 'Task', eventDate: '2027-01-04', priority: 1 } },
    { id: 'a2', op: 'update', table: 'events', rowId: 5, expect: { title: 'Team dinner', eventDate: '2026-12-24' }, fields: { eventDate: '2026-12-26' } },
    { id: 'a3', op: 'done', table: 'events', rowId: 1, expect: { title: 'Renew passport' } },
    { id: 'a4', op: 'done', table: 'events', rowId: 2, expect: { title: 'Check investments' } },
    { id: 'a5', op: 'update', table: 'events', rowId: 3, expect: { title: 'Old name' }, fields: { notes: 'x' } }
  ];
  const r = C.applyInbox(db, changes, TODAY, AT);
  assert.deepStrictEqual(r.results.map(x => x.status), ['applied', 'applied', 'applied', 'applied', 'skipped']);
  assert.strictEqual(ev(db, 6).title, 'Book exam'); assert.strictEqual(ev(db, 5).eventDate, '2026-12-26');
  assert.strictEqual(C.eventState(ev(db, 1), TODAY), 'Done'); assert.strictEqual(ev(db, 2).doneDate, '2026-12-15');
  assert.strictEqual(C.eventState(ev(db, 2), '2027-01-15'), 'Due today'); assert.strictEqual(ev(db, 3).notes, 'book');
  ok('add, update, done (one-off and repeating), stale change skipped');

  const before = all(db); assert.strictEqual(C.applyInbox(db, changes, TODAY, AT).results.length, 0); assert.strictEqual(all(db), before);
  const copy = new SQL.Database(db.export()); C.ensureSchema(copy); assert.strictEqual(C.applyInbox(copy, changes, TODAY, AT).results.length, 0);
  ok('never applied twice, also on a copy of the database');

  const db2 = fresh(), b2 = all(db2);
  const bad = [{ id: 'b1', op: 'delete', table: 'events', rowId: 1, expect: { title: 'Renew passport' } }, { id: 'b2', op: 'update', table: 'commitments', rowId: 1, expect: { title: 'x' }, fields: {} },
    { id: 'b3', op: 'update', table: 'events', rowId: 9, expect: { title: 'x' }, fields: { title: 'y' } }, { id: 'b4', op: 'update', table: 'events', rowId: 1, fields: { title: 'y' } },
    { id: 'b5', op: 'update', table: 'events', rowId: 1, expect: { title: 'Renew passport' }, fields: { doneDate: '2026-12-01' } },
    { id: 'b6', op: 'update', table: 'events', rowId: 1, expect: { title: 'Renew passport' }, fields: { eventDate: '2026-02-30' } },
    { id: 'b7', op: 'add', table: 'events', fields: { title: 'Renew passport', kind: 'Task', eventDate: '2026-12-10' } },
    { id: 'b8', op: 'done', table: 'events', rowId: 5, expect: { title: 'Team dinner' } }, { id: 'b9', op: 'add', table: 'events', fields: { title: 'x', kind: 'Task', eventDate: '2027-01-01' }, extra: 1 }];
  const r2 = C.applyInbox(db2, bad, TODAY, AT);
  assert.ok(r2.results.every(x => x.status === 'skipped' && x.reason)); assert.strictEqual(all(db2), b2);
  ok('bad changes are skipped with a reason and change nothing');

  const db3 = fresh(), b3 = JSON.stringify(C.rowsOf(db3, 'SELECT * FROM settings')) + all(db3), run = db3.run.bind(db3); let k = 0;
  db3.run = (s, p) => { if (/^INSERT OR REPLACE INTO events/.test(s) && ++k === 2) throw new Error('disk full'); return run(s, p); };
  assert.throws(() => C.applyInbox(db3, changes, TODAY, AT)); db3.run = run;
  assert.strictEqual(JSON.stringify(C.rowsOf(db3, 'SELECT * FROM settings')) + all(db3), b3); ok('a database error undoes everything');
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
