// Checks for "My spending" (SPENDING.md). Run from the repo folder:  node tests/spending.test.js
// Uses the bundled sql.js and invented data only (no personal data).
const path = require('path'), assert = require('assert'), JS = path.join(__dirname, '..', 'assets', 'js');
const C = require(path.join(JS, 'core.js')), S = require(path.join(JS, 'spending-core.js')); require(path.join(JS, 'spending-prompt.js'));
const initSqlJs = require(path.join(JS, 'sql-wasm.js')); let n = 0; const ok = m => console.log(++n + ' ok: ' + m), copy = o => JSON.parse(JSON.stringify(o));
(async () => {
  global.window = global; require(path.join(JS, 'sql-wasm-binary.js'));
  const SQL = await initSqlJs({ wasmBinary: Buffer.from(global.SQL_WASM_BASE64, 'base64') });
  const db = new SQL.Database(); C.ensureSchema(db);
  db.run(C.INS('events'), C.dbValues('events', { id: 1, title: 'Keep me', kind: 'Task', eventDate: '2026-12-10', repeatUnit: 'None', repeatEvery: 1, priority: 0 }));
  const old = () => JSON.stringify(['commitments', 'expense_logs', 'events', 'skips'].map(t => C.rowsOf(db, 'SELECT * FROM ' + t))), before = old();
  assert.deepStrictEqual(S.listYears(db), []); ok('a database without spending tables is fine');

  const file = S.sample(2026), p = S.parseFile(JSON.stringify(file)); assert.deepStrictEqual(p.errors, []); S.saveYear(db, p.data, 'now');
  let d = S.readYear(db, 2026); assert.strictEqual(d.lines.length, file.transactions.length); assert.strictEqual(old(), before);
  assert.strictEqual(d.lines[3].merchant, file.transactions[3].merchant); assert.strictEqual(C.getVersion(db), C.SCHEMA_VERSION);
  C.ensureSchema(new SQL.Database(db.export())); ok('a year is saved in its own tables; other tables and the database version do not change');

  const spend = S.r2(file.transactions.filter(t => t.type === 'Spending').reduce((s, t) => s + t.out - t.in, 0)), T = S.totals(S.filterLines(d, S.BLANK(2026)));
  assert.strictEqual(T.spending, spend); assert.strictEqual(S.r2(S.spendingBy(d.lines, 'category').reduce((s, c) => s + c.total, 0)), spend);
  assert.ok(S.checks(d).slice(0, 3).every(c => c.ok)); const M = S.monthly(d), B = S.balances(d);
  assert.strictEqual(M[0].start, B.bankStart); assert.strictEqual(M[M.length - 1].end, B.bankEnd); M.slice(1).forEach((m, i) => assert.strictEqual(m.start, M[i].end));
  M.forEach(m => assert.ok(Math.abs(m.start + m.moneyIn - m.spending + m.other - m.end) < 0.02)); ok('totals, checks and month balances');

  const bad = (f, re) => { const o = copy(file); f(o); const r = S.checkFile(o); assert.ok(r.errors.length && !r.data, 'should reject'); if (re) assert.ok(re.test(r.errors.join(' ')), r.errors.join(' ')); };
  bad(o => { o.format = 'x'; }); bad(o => { o.version = 2; }, /version/); bad(o => { o.year = '2026'; }); bad(o => { o.transactions = []; }); bad(o => { o.transactions[0].date = '2026-02-30'; }, /date/); bad(o => { o.transactions[0].date = '2024-02-03'; }, /not in 2026/);
  bad(o => { o.transactions[0].out = '5'; }); bad(o => { o.transactions[0].out = -5; }); bad(o => { o.transactions[0].type = 'Magic'; }, /type/); bad(o => { o.transactions[0].currency = 'INR'; }, /rate/); bad(o => { o.tally[0].closing = null; }, /Tally/); bad(o => { o.plan[0].months = [1]; }); bad(o => { o.notices = {}; });
  assert.ok(S.parseFile('{bad').errors.length); ok('wrong files are rejected with a reason');

  let o = copy(file); o.transactions.splice(5, 1); S.saveYear(db, S.checkFile(o).data, ''); assert.ok(S.checks(S.readYear(db, 2026)).some(c => !c.ok && /explain/.test(c.title))); 
  o = copy(file); o.tally[3].closing += 1; S.saveYear(db, S.checkFile(o).data, ''); assert.ok(S.checks(S.readYear(db, 2026)).some(c => !c.ok && /closing/.test(c.title))); ok('a missing line or a wrong balance is found');

  S.saveYear(db, p.data, 'now'); d = S.readYear(db, 2026); const L = d.lines.filter(t => t.merchant === 'Noodle House'); S.setCategory(db, 2026, L, 'Fun'); S.setPlan(db, 2026, 'food', 999); S.answer(db, d, 'q1', 'Gifts', 'for a friend');
  d = S.readYear(db, 2026); assert.ok(d.lines.filter(t => t.merchant === 'Noodle House').every(t => t.category === 'Fun')); assert.strictEqual(S.planRows(d).find(r => r.id === 'food').amount, 999); assert.strictEqual(d.lines.find(t => t.question === 'q1').category, 'Gifts');
  const x = S.exportYear(d); S.saveYear(db, p.data, 'again'); let e = S.readYear(db, 2026); assert.strictEqual(JSON.stringify(e.lines), JSON.stringify(d.lines)); assert.deepStrictEqual(e.edits, d.edits);
  const db2 = new SQL.Database(); C.ensureSchema(db2); S.saveYear(db2, S.checkFile(x).data, ''); const f = S.readYear(db2, 2026); assert.strictEqual(JSON.stringify(f.lines), JSON.stringify(d.lines)); assert.deepStrictEqual(f.edits, d.edits); ok('your changes stay when a year is loaded again, also from an exported file');
  S.setCategory(db, 2026, L, 'My own money (do not count)'); assert.ok(S.readYear(db, 2026).lines.filter(t => t.merchant === 'Noodle House').every(t => t.type === 'My own transfer')); S.setPlan(db, 2026, 'food', ''); assert.strictEqual(S.planRows(S.readYear(db, 2026)).find(r => r.id === 'food').amount, 1200); ok('own money leaves the spending; an empty plan box gives the first number back');

  o = copy(S.sample(2027)); let b27 = S.balances(S.readYear(db, 2026)).accounts; S.saveYear(db, S.checkFile(o).data, ''); const c27 = y => S.checks(S.readYear(db, 2027), S.readYear(db, 2026)).find(c => /Goes on/.test(c.title));
  assert.strictEqual(c27().ok, false); b27.forEach(a => { const R = o.tally.filter(t => t.account === a.account), diff = a.closing - R[0].opening; R.forEach(t => { t.opening = S.r2(t.opening + diff); t.closing = S.r2(t.closing + diff); }); }); S.saveYear(db, S.checkFile(o).data, ''); assert.strictEqual(c27().ok, true); ok('the next year must go on from the December balances');
  const years = S.listYears(db).map(y => S.readYear(db, y.year)); assert.deepStrictEqual(years.map(y => y.year), [2027, 2026]); assert.ok(S.compareYears(years).find(r => r.category === 'Rent').years[2026] > 0);

  const t28 = S.prompt(2028, years); assert.ok(/claude_spending_2028\.json/.test(t28) && /end of 2027/.test(t28) && /City Supermarket \| Spending \| Groceries/.test(t28) && /This is a sample rule/.test(t28)); assert.ok(/no data of 2025/.test(S.prompt(2026, [])));
  const js = JSON.parse(/```json\n([\s\S]*?)```/.exec(t28)[1]); S.DOCS.forEach(k => { if (k !== 'changes') assert.ok(js[k], 'prompt shows ' + k); }); ok('the prompt has the rules, shops, last balances and the file format');

  assert.ok(S.parseLoads(null).missing); assert.ok(S.parseLoads('{x').error); assert.ok(S.parseLoads(JSON.stringify({ format: 1, loads: [{ id: 'a', year: 2026, file: '../x.json' }] })).error); assert.strictEqual(S.parseLoads(JSON.stringify({ format: 1, loads: [{ id: 'a', year: 2026, file: 'claude_spending_2026.json' }] })).loads.length, 1); ok('the load list is checked');

  const all = () => JSON.stringify(S.TABLES.map(t => C.rowsOf(db, 'SELECT * FROM ' + t))), b4 = all(), run = db.run.bind(db); db.run = (s, q) => { if (/INTO spend_docs/.test(s)) throw new Error('disk full'); return run(s, q); };
  assert.throws(() => S.saveYear(db, p.data, 'z')); db.run = run; assert.strictEqual(all(), b4); ok('a database error undoes everything');
  S.dropYear(db, 2026, true); assert.deepStrictEqual(S.listYears(db).map(y => y.year), [2027]); assert.strictEqual(old(), before); ok('removing a year leaves everything else');
  console.log('ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
