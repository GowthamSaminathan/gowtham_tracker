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
  ['{bad', '[]', '{"format":3,"changes":[]}', '{"format":1,"changes":[{"id":"p","table":"commitments"}]}', '{"format":1}', doc([{ id: 'a' }, { id: 'a' }]), doc([{ id: 'no spaces' }]), doc([{}]), doc([1])]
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
  // ---- pay (format 2)
  const PAY = [
    { id: 1, name: 'Rent', category: 'Rent', amount: 5000, currency: 'AED', frequency: 'Monthly', every: 1, dueDay: 5, startDate: '2026-10-01', endDate: '', method: 'Bank', notes: '', pausedMonth: '', archived: 0 },
    { id: 2, name: 'Gym', category: 'Health', amount: 300, currency: 'AED', frequency: 'Monthly', every: 1, dueDay: 10, startDate: '2026-10-01', endDate: '', method: '', notes: '', pausedMonth: '2026-12', archived: 0 },
    { id: 3, name: 'Car insurance', category: 'Insurance', amount: 1450, currency: 'AED', frequency: 'Yearly', every: 1, dueDay: 15, dueMonth: 3, startDate: '2026-01-01', endDate: '', method: '', notes: '', pausedMonth: '', archived: 0 },
    { id: 4, name: 'Old phone plan', category: 'Utilities', amount: 99, currency: 'AED', frequency: 'Monthly', every: 1, dueDay: 1, startDate: '2026-01-01', endDate: '', method: '', notes: '', pausedMonth: '', archived: 1 }
  ];
  const payDb = () => {
    const d = fresh();
    PAY.forEach(c => d.run(C.INS('commitments'), C.dbValues('commitments', c)));
    d.run(C.INS('expense_logs'), C.dbValues('expense_logs', { id: 1, actualDate: '2026-11-04', commitmentDate: '2026-11-05', commitmentId: 1, category: 'Rent', item: 'Rent', amount: 5000, currency: 'AED', method: 'Bank', notes: '' }));
    d.run('INSERT INTO skips (commitmentId, commitmentDate) VALUES (?, ?)', [1, '2026-10-05']);
    return d;
  };
  const payAll = d => JSON.stringify(['commitments', 'expense_logs', 'skips', 'events'].map(t => C.rowsOf(d, `SELECT * FROM ${t}`)));
  const cm = (d, id) => C.rowsOf(d, `SELECT * FROM commitments WHERE id = ${id}`)[0];
  const status = (d, id) => C.statusOf({ ...cm(d, id), archived: cm(d, id).archived }, C.buildPaidIndex(C.rowsOf(d, 'SELECT * FROM expense_logs')), TODAY, C.buildSkipIndex(C.rowsOf(d, 'SELECT * FROM skips'))).status;

  assert.ok(C.parseInbox(JSON.stringify({ format: 2, changes: [{ id: 'p', table: 'commitments' }] })).changes);
  assert.strictEqual(status(payDb(), 1), 'Overdue');
  const pdb = payDb();
  const good = [
    { id: 'p1', op: 'add', table: 'commitments', fields: { name: 'Car insurance', category: 'Insurance', amount: 1600, currency: 'AED', frequency: 'Yearly', dueDay: 1, dueMonth: 6, startDate: '2027-01-01' } },
    { id: 'p2', op: 'paid', table: 'commitments', rowId: 1, expect: { name: 'Rent', amount: 5000 } },
    { id: 'p3', op: 'skip', table: 'commitments', rowId: 2, date: '2026-12-10', expect: { name: 'Gym' } },
    { id: 'p4', op: 'update', table: 'commitments', rowId: 3, expect: { name: 'Car insurance', amount: 1450 }, fields: { amount: 1500, notes: 'new quote' } },
    { id: 'p5', op: 'paid', table: 'commitments', rowId: 3, date: '2027-03-15', expect: { name: 'Car insurance' }, fields: { actualDate: '2026-12-17', amount: 1490, notes: 'paid early' } },
    { id: 'e1', op: 'update', table: 'events', rowId: 5, expect: { title: 'Team dinner' }, fields: { priority: 2 } }
  ];
  const pr = C.applyInbox(pdb, good, TODAY, AT);
  assert.deepStrictEqual(pr.results.map(x => x.status), ['applied', 'applied', 'applied', 'applied', 'applied', 'applied'], JSON.stringify(pr.results));
  assert.strictEqual(cm(pdb, 5).name, 'Car insurance'); assert.strictEqual(cm(pdb, 5).dueMonth, 6); assert.strictEqual(cm(pdb, 5).method, '');
  const l2 = C.rowsOf(pdb, 'SELECT * FROM expense_logs WHERE id = 2')[0];
  assert.deepStrictEqual({ ...l2 }, { id: 2, actualDate: TODAY, commitmentDate: '2026-12-05', commitmentId: 1, category: 'Rent', item: 'Rent', amount: 5000, currency: 'AED', method: 'Bank', notes: 'Payment for due date 2026-12-05' });
  assert.strictEqual(pr.results[1].date, '2026-12-05'); assert.strictEqual(status(pdb, 1), 'Paid');
  assert.ok(C.rowsOf(pdb, "SELECT * FROM skips WHERE commitmentId = 2 AND commitmentDate = '2026-12-10'").length); assert.strictEqual(cm(pdb, 2).pausedMonth, null);
  assert.strictEqual(cm(pdb, 3).amount, 1500); assert.strictEqual(cm(pdb, 3).notes, 'new quote');
  const l3 = C.rowsOf(pdb, 'SELECT * FROM expense_logs WHERE id = 3')[0];
  assert.strictEqual(l3.amount, 1490); assert.strictEqual(l3.actualDate, '2026-12-17'); assert.strictEqual(l3.commitmentDate, '2027-03-15'); assert.strictEqual(l3.notes, 'paid early');
  assert.strictEqual(ev(pdb, 5).priority, 2);
  const pb = payAll(pdb); assert.strictEqual(C.applyInbox(pdb, good, TODAY, AT).results.length, 0); assert.strictEqual(payAll(pdb), pb);
  ok('pay: add, mark paid (picked and given date), skip (resumes a pause), update; events in format 2; never twice');

  const bdb = payDb(), bb = payAll(bdb);
  const pbad = [
    { id: 'q1', op: 'add', table: 'commitments', fields: { name: 'Rent', category: 'Rent', amount: 5000, currency: 'AED', frequency: 'Monthly', every: 1, dueDay: 5, startDate: '2026-10-01' } },
    { id: 'q2', op: 'add', table: 'commitments', fields: { name: 'X', amount: -5, currency: 'AED', frequency: 'Monthly', dueDay: 1, startDate: '2027-01-01' } },
    { id: 'q3', op: 'add', table: 'commitments', fields: { name: 'X', amount: 5, currency: 'aed', frequency: 'Monthly', dueDay: 1, startDate: '2027-01-01' } },
    { id: 'q4', op: 'add', table: 'commitments', fields: { name: 'X', amount: 5, currency: 'AED', frequency: 'Monthly', startDate: '2027-01-01' } },
    { id: 'q5', op: 'add', table: 'commitments', fields: { name: 'X', amount: 5, currency: 'AED', frequency: 'Weekly', dueDay: 1, startDate: '2027-01-01' } },
    { id: 'q6', op: 'add', table: 'commitments', fields: { name: 'X', amount: 5, currency: 'AED', frequency: 'Monthly', dueDay: 1, startDate: '2027-01-01', archived: 1 } },
    { id: 'q7', op: 'update', table: 'commitments', rowId: 1, expect: { name: 'Rent' }, fields: { name: 'Home rent' } },
    { id: 'q8', op: 'update', table: 'commitments', rowId: 1, expect: { name: 'Rent' }, fields: { dueDay: 6 } },
    { id: 'q9', op: 'update', table: 'commitments', rowId: 1, expect: { name: 'Rent', amount: 4000 }, fields: { amount: 5500 } },
    { id: 'q10', op: 'update', table: 'commitments', rowId: 1, expect: { name: 'Rent' }, fields: { amount: 5000 } },
    { id: 'q11', op: 'update', table: 'commitments', rowId: 4, expect: { name: 'Old phone plan' }, fields: { amount: 50 } },
    { id: 'q12', op: 'paid', table: 'commitments', rowId: 1, date: '2026-11-05', expect: { name: 'Rent' } },
    { id: 'q13', op: 'paid', table: 'commitments', rowId: 1, date: '2026-12-06', expect: { name: 'Rent' } },
    { id: 'q14', op: 'paid', table: 'commitments', rowId: 1, date: '2026-12-05', expect: { name: 'Rent' }, fields: { actualDate: '2026-12-19' } },
    { id: 'q15', op: 'paid', table: 'commitments', rowId: 4, expect: { name: 'Old phone plan' } },
    { id: 'q16', op: 'paid', table: 'commitments', rowId: 1, expect: { title: 'Rent' } },
    { id: 'q17', op: 'skip', table: 'commitments', rowId: 1, expect: { name: 'Rent' } },
    { id: 'q18', op: 'skip', table: 'commitments', rowId: 1, date: '2026-10-05', expect: { name: 'Rent' } },
    { id: 'q19', op: 'skip', table: 'commitments', rowId: 1, date: '2026-11-05', expect: { name: 'Rent' } },
    { id: 'q20', op: 'skip', table: 'commitments', rowId: 1, date: '2026-12-05', expect: { name: 'Rent' }, fields: { notes: 'x' } },
    { id: 'q21', op: 'delete', table: 'commitments', rowId: 1, expect: { name: 'Rent' } },
    { id: 'q22', op: 'update', table: 'expense_logs', rowId: 1, expect: { name: 'Rent' }, fields: { amount: 1 } },
    { id: 'q23', op: 'update', table: 'constructor', rowId: 1 },
    { id: 'q24', op: 'update', table: 'commitments', rowId: 1, expect: { name: 'Rent' }, fields: { constructor: 1 } },
    { id: 'q25', op: 'update', table: 'events', rowId: 1, expect: { title: 'Renew passport' }, fields: { toString: 'x' } },
    { id: 'q26', op: 'update', table: 'commitments', rowId: 1, expect: { name: 'Rent' }, fields: { amount: '5500' } },
    { id: 'q27', op: 'paid', table: 'commitments', rowId: 99, expect: { name: 'Rent' } },
    { id: 'q28', op: 'update', table: 'commitments', rowId: 1, date: '2026-12-05', expect: { name: 'Rent' }, fields: { amount: 1 } },
    { id: 'q29', op: 'done', table: 'events', rowId: 1, date: '2026-12-05', expect: { title: 'Renew passport' } }
  ];
  const br = C.applyInbox(bdb, pbad, TODAY, AT);
  if (process.env.SHOW) br.results.forEach(x => console.log(x.id, x.reason));
  br.results.forEach(x => assert.ok(x.status === 'skipped' && x.reason, JSON.stringify(x)));
  assert.strictEqual(payAll(bdb), bb);
  ok('pay: duplicates, bad fields, stale rows, archived rows, orphaned payments, wrong dates, unknown ops and tables are skipped and change nothing');

  const rdb = payDb(), rb = JSON.stringify(C.rowsOf(rdb, 'SELECT * FROM settings')) + payAll(rdb), rrun = rdb.run.bind(rdb);
  rdb.run = (s, p) => { if (/^INSERT INTO expense_logs/.test(s)) throw new Error('disk full'); return rrun(s, p); };
  assert.throws(() => C.applyInbox(rdb, good, TODAY, AT)); rdb.run = rrun;
  assert.strictEqual(JSON.stringify(C.rowsOf(rdb, 'SELECT * FROM settings')) + payAll(rdb), rb); ok('pay: a database error undoes everything');
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
