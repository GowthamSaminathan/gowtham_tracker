/* spending-core.js - "My spending" (one full year of bank and card statements), pure logic without screen code.
 * Works in the browser (window.SpendCore) and in Node (require), like core.js.
 *  - own tables (spend_*), created next to the existing ones; nothing else in the database is read or changed
 *  - checks and loads a yearly file (format: SPENDING.md), one year at a time
 *  - totals, monthly balances, plan for the next year, year comparison
 *  - builds the prompt that makes the next yearly file
 * This file is public. Names, shops and rules of the owner are never written here: they come from the loaded data. */
(function (root) {
    'use strict';
    const FORMAT = 'tracker-spending', VERSION = 1, MAX_BYTES = 12 * 1024 * 1024, MAX_LINES = 20000;
    const INBOX = { file: 'claude_spending.json', resultFile: 'claude_spending_result.json', data: /^claude_spending_\d{4}\.json$/ };
    const TYPES = ['Spending', 'Money in', 'My own transfer', 'Family and friends', 'Investment', 'Instalment plan', 'Loan received'];
    const CATEGORIES = ['Rent', 'Bills', 'Groceries', 'Eating out', 'Home', 'Car', 'Fuel', 'Taxi', 'Travel', 'Insurance', 'Loans', 'Gold', 'Online shopping', 'Clothes', 'Electronics', 'Subscriptions', 'Personal care',
        'Government', 'Education', 'Fun', 'Drinks', 'Gifts', 'Donation', 'Cash withdrawn', 'Bank fees', 'Medical: other', 'Other', 'Not clear yet'];
    // Choices that are not spending: picking one also changes the kind of the line.
    const SPECIAL = { 'Family and friends (keep apart)': ['Family and friends', 'Friends'], 'My own money (do not count)': ['My own transfer', 'Between my accounts'], 'Money in': ['Money in', 'Other money in'] };
    const DOCS = ['tally', 'files', 'transfers', 'repeating', 'fees', 'ledger', 'notices', 'questions', 'changes', 'plan', 'bigBills', 'start', 'flow', 'rules'];

    /* ------------------------------------------------------------------ tables */
    const DDL = [
        "CREATE TABLE IF NOT EXISTS spend_years (year INTEGER PRIMARY KEY, loadedAt TEXT NOT NULL DEFAULT '', info TEXT NOT NULL DEFAULT '{}')",
        // Words that repeat on thousands of lines (accounts, shops, categories…) are stored once in spend_names: a year then
        // needs about half the space, which matters because the database lives in the browser's storage (about 5 MB).
        "CREATE TABLE IF NOT EXISTS spend_names (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
        "CREATE TABLE IF NOT EXISTS spend_tx (year INTEGER NOT NULL, n INTEGER NOT NULL, date TEXT NOT NULL, person INTEGER NOT NULL, account INTEGER NOT NULL, type INTEGER NOT NULL, merchant INTEGER NOT NULL, category INTEGER NOT NULL, details TEXT NOT NULL DEFAULT '', moneyOut REAL NOT NULL DEFAULT 0, moneyIn REAL NOT NULL DEFAULT 0, currency INTEGER NOT NULL, baseAmount REAL NOT NULL DEFAULT 0, budget INTEGER NOT NULL, oneTime INTEGER NOT NULL DEFAULT 0, question INTEGER NOT NULL, source INTEGER NOT NULL, PRIMARY KEY (year, n)) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS spend_docs (year INTEGER NOT NULL, name TEXT NOT NULL, json TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (year, name)) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS spend_edits (year INTEGER NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL DEFAULT '', PRIMARY KEY (year, kind, key)) WITHOUT ROWID"
    ];
    const TABLES = ['spend_years', 'spend_names', 'spend_tx', 'spend_docs', 'spend_edits'];
    const NAMED = ['person', 'account', 'type', 'merchant', 'category', 'currency', 'budget', 'question', 'source'];
    const createTables = db => DDL.forEach(s => db.run(s));

    /* ------------------------------------------------------------------ small helpers */
    const r2 = v => Math.round((Number(v) + Number.EPSILON * Math.sign(v)) * 100) / 100;
    const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
    const num = v => typeof v === 'number' && Number.isFinite(v);
    const txt = (v, max = 400) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice(0, max);
    const validDate = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); if (!m) return false; const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]; };
    const sumBy = (rows, f) => rows.reduce((s, r) => s + f(r), 0);
    const group = (rows, key) => { const m = new Map(); rows.forEach(r => { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }); return m; };
    const query = (db, sql, params = []) => { const st = db.prepare(sql), out = []; try { st.bind(params); while (st.step()) out.push(st.getAsObject()); } finally { st.free(); } return out; };
    const tx = (db, fn) => { db.run('BEGIN'); try { const r = fn(); db.run('COMMIT'); return r; } catch (e) { try { db.run('ROLLBACK'); } catch (_) { } throw e; } };
    // The same statement line has the same key in every version of a yearly file, so category changes survive a reload.
    const lineKey = t => [t.date, t.account, t.moneyOut, t.moneyIn, t.details].join('|').slice(0, 500);

    /* ------------------------------------------------------------------ yearly file: check */
    function parseFile(text) {
        const s = String(text ?? '').replace(/^\ufeff/, '');
        if (s.length > MAX_BYTES) return { errors: ['The file is too big.'] };
        let o; try { o = JSON.parse(s); } catch (e) { return { errors: ['This is not a valid JSON file: ' + e.message] }; }
        return checkFile(o);
    }
    function checkFile(o) {
        const errors = [], bad = m => { if (errors.length < 12) errors.push(m); };
        if (!isObj(o) || o.format !== FORMAT) return { errors: [`This is not a yearly spending file ("format" must be "${FORMAT}").`] };
        if (o.version !== VERSION) return { errors: [`This file has version ${txt(o.version, 10)}, but this app reads version ${VERSION}.`] };
        const year = o.year; if (!Number.isInteger(year) || year < 2000 || year > 2100) return { errors: ['"year" must be a year such as 2026.'] };
        const cur = o.currency; if (!/^[A-Z]{3}$/.test(cur || '')) bad('"currency" must be 3 capital letters, such as AED.');
        const rates = isObj(o.rates) ? o.rates : {};
        Object.entries(rates).forEach(([k, v]) => { if (!/^[A-Z]{3}$/.test(k) || !num(v) || v <= 0) bad(`"rates" has a wrong value for ${txt(k, 10)}.`); });
        if (!Array.isArray(o.transactions) || !o.transactions.length) bad('"transactions" is empty.');
        else if (o.transactions.length > MAX_LINES) bad(`More than ${MAX_LINES} lines.`);
        const lines = [];
        if (!errors.length) o.transactions.forEach((t, i) => {
            const at = `Line ${i + 1}`;
            if (!isObj(t)) return bad(at + ' is not an object.');
            if (!validDate(t.date)) return bad(`${at}: wrong date "${txt(t.date, 20)}".`);
            if (t.date < `${year - 1}-11-15` || t.date > `${year + 1}-01-31`) return bad(`${at}: the date ${t.date} is not in ${year}.`);
            const out = t.out ?? 0, inn = t.in ?? 0;
            if (!num(out) || !num(inn) || out < 0 || inn < 0) return bad(`${at}: "out" and "in" must be numbers, 0 or more.`);
            if (out && inn) return bad(`${at}: only one of "out" and "in" can have an amount.`);
            if (!TYPES.includes(t.type)) return bad(`${at}: unknown type "${txt(t.type, 40)}".`);
            if (!t.account || !t.merchant || !t.category) return bad(`${at}: account, merchant and category are needed.`);
            const c = t.currency || cur; if (c !== cur && !num(rates[c])) return bad(`${at}: there is no rate for ${txt(c, 10)}.`);
            lines.push({ n: i + 1, date: t.date, person: txt(t.person, 60), account: txt(t.account, 80), type: t.type, merchant: txt(t.merchant, 120), category: txt(t.category, 60), details: txt(t.text, 400), moneyOut: r2(out), moneyIn: r2(inn), currency: c,
                baseAmount: r2((out - inn) / (c === cur ? 1 : rates[c])), budget: txt(t.budget, 30), oneTime: t.oneTime ? 1 : 0, question: txt(t.question, 60), source: txt(t.source, 120) });
        });
        const docs = {};
        DOCS.forEach(k => { const v = o[k]; if (v === undefined) return; if (!Array.isArray(v) || v.length > 5000 || !v.every(x => isObj(x) || (k === 'rules' && typeof x === 'string'))) return bad(`"${k}" must be a list.`); docs[k] = v; });
        (docs.tally || []).forEach((t, i) => {
            if (!t.account || !['bank', 'card'].includes(t.kind) || !/^\d{4}-\d{2}$/.test(t.month || '') || !['opening', 'in', 'out', 'closing'].every(k => num(t[k]))) bad(`Tally row ${i + 1} needs account, kind (bank or card), month (YYYY-MM), opening, in, out and closing.`);
            else if ((t.currency || cur) !== cur && !num(rates[t.currency])) bad(`Tally row ${i + 1}: there is no rate for ${txt(t.currency, 10)}.`);
        });
        (docs.plan || []).forEach((p, i) => { if (!p.id || !p.name || !p.group || !num(p.amount)) bad(`Plan row ${i + 1} needs id, group, name and amount.`); if (p.months !== undefined && !(Array.isArray(p.months) && p.months.length === 12 && p.months.every(num))) bad(`Plan row ${i + 1}: "months" must have 12 numbers.`); });
        (docs.questions || []).forEach((q, i) => { if (!q.id || !q.title) bad(`Question ${i + 1} needs id and title.`); });
        if (errors.length) return { errors };
        const info = { year, currency: cur, rates, rateNote: txt(o.rateNote, 300), title: txt(o.title, 120), created: txt(o.created, 30), covers: isObj(o.covers) ? { from: txt(o.covers.from, 10), to: txt(o.covers.to, 10), note: txt(o.covers.note, 400) } : {} };
        const edits = Array.isArray(o.edits) ? o.edits.filter(e => isObj(e) && ['cat', 'plan', 'answer'].includes(e.kind) && typeof e.key === 'string').map(e => ({ kind: e.kind, key: e.key.slice(0, 500), value: txt(e.value, 1000) })) : [];
        return { errors: [], data: { year, info, lines, docs, edits } };
    }

    // claude_spending.json: a small list that says which yearly file in the OneDrive app folder has to be loaded.
    function parseLoads(text) {
        if (text === null || text === undefined || !String(text).trim()) return { missing: true, loads: [] };
        let o; try { o = JSON.parse(String(text).replace(/^\ufeff/, '')); } catch (e) { return { error: 'not valid JSON: ' + e.message, loads: [] }; }
        if (!isObj(o) || o.format !== 1 || !Array.isArray(o.loads) || o.loads.length > 20) return { error: '"format" must be 1 and "loads" a list of at most 20', loads: [] };
        const ids = new Set();
        for (const l of o.loads) { if (!isObj(l) || !/^[A-Za-z0-9._:-]{1,64}$/.test(l.id || '') || ids.has(l.id) || !Number.isInteger(l.year) || !INBOX.data.test(l.file || '') || !l.file.includes(String(l.year))) return { error: 'every load needs its own id, a year and a file name such as claude_spending_2026.json', loads: [] }; ids.add(l.id); }
        return { loads: o.loads.map(l => ({ id: l.id, year: l.year, file: l.file })) };
    }

    /* ------------------------------------------------------------------ yearly file: save, read, remove */
    const INS_TX = 'INSERT INTO spend_tx (year, n, date, person, account, type, merchant, category, details, moneyOut, moneyIn, currency, baseAmount, budget, oneTime, question, source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)';
    const setEdit = (db, year, kind, key, value) => db.run('INSERT OR REPLACE INTO spend_edits (year, kind, key, value) VALUES (?,?,?,?)', [year, kind, key, String(value)]);
    function dropYear(db, year, withEdits) {
         ['spend_years', 'spend_tx', 'spend_docs'].concat(withEdits ? ['spend_edits'] : []).forEach(t => db.run(`DELETE FROM ${t} WHERE year = ?`, [year])); }
    // Turns a word into its number in spend_names (added when new).
    function namer(db) {
        const ids = new Map(query(db, 'SELECT id, name FROM spend_names').map(r => [r.name, r.id])); let next = Math.max(0, ...ids.values()) + 1;
        return v => { v = String(v ?? ''); if (!ids.has(v)) { db.run('INSERT INTO spend_names (id, name) VALUES (?,?)', [next, v]); ids.set(v, next++); } return ids.get(v); };
    }
    const tidyNames = db => db.run('DELETE FROM spend_names WHERE id NOT IN (' + NAMED.map(c => `SELECT ${c} FROM spend_tx`).join(' UNION ') + ')');
    // Replaces one year. Your own changes of that year (categories, answers, plan numbers) are kept and applied again.
    function saveYear(db, data, at) {
        tx(db, () => {
            createTables(db); dropYear(db, data.year, false);
            db.run('INSERT INTO spend_years (year, loadedAt, info) VALUES (?,?,?)', [data.year, at || '', JSON.stringify(data.info)]);
            const st = db.prepare(INS_TX), id = namer(db);
            try { data.lines.forEach(t => st.run([data.year, t.n, t.date, id(t.person), id(t.account), id(t.type), id(t.merchant), id(t.category), t.details, t.moneyOut, t.moneyIn, id(t.currency), t.baseAmount, id(t.budget), t.oneTime, id(t.question), id(t.source)])); } finally { st.free(); }
            Object.entries(data.docs).forEach(([k, v]) => db.run('INSERT INTO spend_docs (year, name, json) VALUES (?,?,?)', [data.year, k, JSON.stringify(v)]));
            data.edits.forEach(e => db.run('INSERT OR IGNORE INTO spend_edits (year, kind, key, value) VALUES (?,?,?,?)', [data.year, e.kind, e.key, e.value]));
            const cats = new Map(query(db, "SELECT key, value FROM spend_edits WHERE year = ? AND kind = 'cat'", [data.year]).map(e => [e.key, e.value]));
            if (cats.size) data.lines.forEach(t => { const c = cats.get(lineKey(t)); if (c) applyCategory(db, data.year, [t.n], c); });
            tidyNames(db);
        });
    }
    const listYears = db => { try { return query(db, 'SELECT year, loadedAt, info FROM spend_years ORDER BY year DESC').map(r => ({ year: r.year, loadedAt: r.loadedAt, info: safeJSON(r.info, {}) })); } catch (e) { return []; } };
    function safeJSON(s, d) { try { return JSON.parse(s); } catch (e) { return d; } }
    function readLines(db, year) {
        const name = new Map(query(db, 'SELECT id, name FROM spend_names').map(r => [r.id, r.name]));
        return query(db, 'SELECT * FROM spend_tx WHERE year = ? ORDER BY n', [year]).map(t => { NAMED.forEach(c => { t[c] = name.get(t[c]) || ''; }); return t; });
    }
    function readYear(db, year) {
        const y = listYears(db).find(x => x.year === year); if (!y) return null;
        const docs = {}; DOCS.forEach(k => { docs[k] = []; });
        query(db, 'SELECT name, json FROM spend_docs WHERE year = ?', [year]).forEach(r => { const v = safeJSON(r.json, []); docs[r.name] = Array.isArray(v) ? v : []; });
        const edits = { cat: {}, plan: {}, answer: {} };
        query(db, 'SELECT kind, key, value FROM spend_edits WHERE year = ?', [year]).forEach(e => { if (edits[e.kind]) edits[e.kind][e.key] = e.value; });
        return { year, loadedAt: y.loadedAt, info: y.info, base: y.info.currency || 'AED', docs, edits, lines: readLines(db, year) };
    }
    // The same format as the file that was loaded, with your changes inside, so it can be loaded again on any device.
    function exportYear(d) {
        const i = d.info, o = { format: FORMAT, version: VERSION, year: d.year, title: i.title, created: i.created, currency: i.currency, rates: i.rates, rateNote: i.rateNote, covers: i.covers };
        o.transactions = d.lines.map(t => ({ date: t.date, person: t.person, account: t.account, type: t.type, merchant: t.merchant, category: t.category, text: t.details, out: t.moneyOut, in: t.moneyIn, currency: t.currency, budget: t.budget, oneTime: !!t.oneTime, question: t.question, source: t.source }));
        DOCS.forEach(k => { if (d.docs[k].length) o[k] = d.docs[k]; });
        o.edits = Object.entries(d.edits).flatMap(([kind, m]) => Object.entries(m).map(([key, value]) => ({ kind, key, value })));
        return o;
    }
    function applyCategory(db, year, ns, choice) {
        const sp = SPECIAL[choice], type = sp ? sp[0] : 'Spending', cat = sp ? sp[1] : choice;
        // the plan group follows the category: use the group most lines of that category already have
        const id = namer(db), b = type === 'Spending' ? query(db, 'SELECT budget, COUNT(*) AS c FROM spend_tx WHERE year = ? AND category = ? AND type = ? AND budget <> ? GROUP BY budget ORDER BY c DESC LIMIT 1', [year, id(cat), id('Spending'), id('')])[0] : null;
        ns.forEach(n => db.run('UPDATE spend_tx SET type = ?, category = ?, budget = ? WHERE year = ? AND n = ?', [id(type), id(cat), b ? b.budget : id(''), year, n]));
    }
    function setCategory(db, year, lines, choice) {
        tx(db, () => { lines.forEach(t => setEdit(db, year, 'cat', lineKey(t), choice)); applyCategory(db, year, lines.map(t => t.n), choice); });
    }
    const setPlan = (db, year, id, value) => { if (value === '' || value === null) db.run("DELETE FROM spend_edits WHERE year = ? AND kind = 'plan' AND key = ?", [year, id]); else setEdit(db, year, 'plan', id, r2(Math.max(0, Number(value) || 0))); };
    function answer(db, d, q, choice, note) {
        const lines = d.lines.filter(t => t.question === q);
        tx(db, () => { setEdit(db, d.year, 'answer', q, JSON.stringify({ category: choice, note: txt(note, 500) })); if (choice) { lines.forEach(t => setEdit(db, d.year, 'cat', lineKey(t), choice)); applyCategory(db, d.year, lines.map(t => t.n), choice); } });
    }

    /* ------------------------------------------------------------------ totals (in = money in, "spending" is after refunds) */
    const BLANK = year => ({ q: '', from: `${year}-01-01`, to: `${year}-12-31`, person: '', account: '', category: '', merchant: '', type: '', dir: '', min: '', max: '', unit: '', question: '' });
    function filterLines(d, f) {
        const q = String(f.q || '').toLowerCase().trim(), lo = f.min === '' ? null : +f.min, hi = f.max === '' ? null : +f.max;
        return d.lines.filter(t => {
            const amt = f.unit ? t.moneyOut + t.moneyIn : Math.abs(t.baseAmount);
            return (!f.from || t.date >= f.from) && (!f.to || t.date <= f.to) && (!f.person || t.person === f.person) && (!f.account || t.account === f.account) && (!f.category || t.category === f.category) && (!f.merchant || t.merchant === f.merchant)
                && (!f.type || t.type === f.type) && (!f.question || t.question === f.question) && (f.dir !== 'out' || t.moneyOut > 0) && (f.dir !== 'in' || t.moneyIn > 0) && (!f.unit || t.currency === f.unit) && (lo === null || amt >= lo) && (hi === null || amt <= hi)
                && (!q || `${t.merchant} ${t.details} ${t.category} ${t.account} ${t.moneyOut || t.moneyIn} ${(t.moneyOut || t.moneyIn).toFixed(2)}`.toLowerCase().includes(q));
        });
    }
    const valueOf = unit => t => (unit ? t.moneyOut - t.moneyIn : t.baseAmount);
    function totals(lines, unit) {
        const v = valueOf(unit), of = f => r2(sumBy(lines.filter(f), v));
        return { lines: lines.length, spending: of(t => t.type === 'Spending'), moneyIn: r2(-sumBy(lines.filter(t => t.type === 'Money in'), v)), loans: of(t => t.type === 'Spending' && t.category === 'Loans'), notClear: of(t => t.type === 'Spending' && t.category === 'Not clear yet'),
            people: of(t => t.type === 'Family and friends'), invested: of(t => t.type === 'Investment'), out: of(t => t.moneyOut > 0), in: r2(-sumBy(lines.filter(t => t.moneyIn > 0), v)) };
    }
    // [{ key, total, times, months: { '2026-01': 12.5 } }] of the spending, biggest first
    function spendingBy(lines, key, unit) {
        const v = valueOf(unit);
        return [...group(lines.filter(t => t.type === 'Spending'), t => t[key])].map(([k, rows]) => { const months = {}; rows.forEach(t => { const m = t.date.slice(0, 7); months[m] = (months[m] || 0) + v(t); }); Object.keys(months).forEach(m => { months[m] = r2(months[m]); }); return { key: k, total: r2(sumBy(rows, v)), times: rows.filter(t => t.moneyOut > 0).length, months }; }).sort((a, b) => b.total - a.total);
    }
    function monthsOf(lines) { return [...new Set(lines.map(t => t.date.slice(0, 7)))].sort(); }
    function inAndOut(lines, unit) { const v = valueOf(unit); return monthsOf(lines).map(m => { const L = lines.filter(t => t.date.startsWith(m)); return { month: m, moneyIn: r2(-sumBy(L.filter(t => t.type === 'Money in'), v)), spending: r2(sumBy(L.filter(t => t.type === 'Spending'), v)) }; }); }

    /* ------------------------------------------------------------------ balances: every year goes on from what was left in December */
    const toBase = (d, v, c) => (c && c !== d.base ? v / d.info.rates[c] : v);
    function accountsOf(d) {
        return [...group(d.docs.tally, t => t.account)].map(([account, rows]) => { rows = rows.slice().sort((a, b) => a.month.localeCompare(b.month)); const a = rows[0], z = rows[rows.length - 1]; return { account, kind: a.kind, currency: a.currency || d.base, opening: a.opening, closing: z.closing, rows }; });
    }
    function balances(d) {
        const acc = accountsOf(d), at = (kind, k) => r2(sumBy(acc.filter(a => a.kind === kind), a => toBase(d, a[k], a.currency)));
        return { accounts: acc, bankStart: at('bank', 'opening'), bankEnd: at('bank', 'closing'), cardStart: at('card', 'opening'), cardEnd: at('card', 'closing') };
    }
    // Month by month: what was in the bank, what came in, what was spent, all other moves, what was left.
    function monthly(d) {
        const banks = accountsOf(d).filter(a => a.kind === 'bank'); if (!banks.length) return [];
        const io = new Map(inAndOut(d.lines).map(m => [m.month, m])), months = [...new Set(banks.flatMap(a => a.rows.map(r => r.month)))].sort(), last = new Map(banks.map(a => [a.account, a.rows[0].opening]));
        return months.map(m => {
            const start = r2(sumBy(banks, a => toBase(d, last.get(a.account), a.currency)));
            banks.forEach(a => { const r = a.rows.find(x => x.month === m); if (r) last.set(a.account, r.closing); });
            const end = r2(sumBy(banks, a => toBase(d, last.get(a.account), a.currency))), x = io.get(m) || { moneyIn: 0, spending: 0 };
            return { month: m, start, moneyIn: x.moneyIn, spending: x.spending, other: r2(end - start - x.moneyIn + x.spending), end };
        });
    }
    // Every check that a careful person would do by hand. level: ok | warn
    function checks(d, prev) {
        const out = [], add = (ok, title, text) => out.push({ ok, title, text }), acc = accountsOf(d), near = (a, b) => Math.abs(a - b) < 0.011, bad = [], gaps = [], diff = [];
        acc.forEach(a => {
            const sign = a.kind === 'card' ? -1 : 1;
            a.rows.forEach((r, i) => { if (!near(r2(r.opening + sign * (r.in - r.out)), r.closing)) bad.push(`${a.account} ${r.period || r.month}`); if (i && !near(a.rows[i - 1].closing, r.opening)) gaps.push(`${a.account} ${r.period || r.month}`); });
            const L = d.lines.filter(t => t.account === a.account), move = r2(sumBy(L, t => t.moneyIn - t.moneyOut) * sign), real = r2(a.closing - a.opening);
            if (!near(move, real)) diff.push(`${a.account}: lines give ${move}, balance moved ${real}`);
        });
        const list = x => x.slice(0, 6).join('; ') + (x.length > 6 ? ` and ${x.length - 6} more` : '');
        if (!acc.length) add(false, 'No account tally in this file', 'Balances cannot be checked.');
        else {
            add(!bad.length, 'Opening + in − out = closing', bad.length ? 'Does not match: ' + list(bad) : `${d.docs.tally.length} of ${d.docs.tally.length} months match.`);
            add(!gaps.length, 'Each month starts where the last one ended', gaps.length ? 'Break before: ' + list(gaps) : 'No missing days between months.');
            add(!diff.length, 'All lines together explain the change in every balance', diff.length ? list(diff) : `${acc.length} accounts match.`);
        }
        const seen = new Set(acc.map(a => a.account)), no = [...new Set(d.lines.map(t => t.account))].filter(a => !seen.has(a));
        if (no.length) add(true, 'Accounts without balances', no.join(', ') + ': the file has no balances, so these cannot be checked.');
        if (prev) {
            const p = new Map(accountsOf(prev).map(a => [a.account, a])), miss = acc.filter(a => p.has(a.account) && !near(p.get(a.account).closing, a.opening)).map(a => `${a.account}: ${prev.year} ended with ${p.get(a.account).closing}, ${d.year} starts with ${a.opening}`);
            add(!miss.length, `Goes on from December ${prev.year}`, miss.length ? list(miss) + `. If the ${prev.year} data stopped before 31 December, load a complete ${prev.year} file.` : 'Every account starts with the amount that was left.');
        }
        const nc = d.lines.filter(t => t.category === 'Not clear yet').length; if (nc) add(false, 'Lines that are not clear yet', `${nc} line(s). See Questions.`);
        return out;
    }

    /* ------------------------------------------------------------------ plan for the next year */
    function planRows(d) {
        const L = d.lines.filter(t => t.date.startsWith(d.year + '-')), known = new Set(d.docs.plan.map(p => p.id)), rest = known.has('oth') ? 'oth' : '';
        const lines = d.docs.plan.map(p => {
            const inc = p.group === 'Income', rows = inc ? L.filter(t => t.type === 'Money in' && t.category === 'Salary' && (!p.person || t.person === p.person)) : L.filter(t => t.type === 'Spending' && (t.budget === p.id || (p.id === rest && !known.has(t.budget))));
            const total = r2(sumBy(rows, t => t.baseAmount) * (inc ? -1 : 1)), one = r2(sumBy(rows.filter(t => t.oneTime), t => t.baseAmount)), mine = d.edits.plan[p.id], amount = mine === undefined ? p.amount : Number(mine);
            return { id: p.id, kind: 'line', group: p.group, name: p.name, total, oneTime: inc ? 0 : one, month: r2(total / (inc ? Math.max(1, rows.length) : 12)), start: p.amount, amount, changed: mine !== undefined, year: r2(amount * 12), note: p.note || '', months: p.months || null };
        });
        return [...new Set(lines.map(x => x.group))].flatMap(g => { const R = lines.filter(x => x.group === g), s = k => r2(sumBy(R, x => x[k])); return [{ id: 'g:' + g, kind: 'group', group: g, name: g, total: s('total'), oneTime: s('oneTime'), month: s('month'), amount: s('amount'), year: s('year'), note: '' }, ...R]; });
    }
    function planSums(rows) { const g = rows.filter(r => r.kind === 'group'), i = g.filter(r => r.group === 'Income'), o = g.filter(r => r.group !== 'Income'), s = (R, k) => r2(sumBy(R, r => r[k])); return { income: s(i, 'amount'), plan: s(o, 'amount'), left: r2(s(i, 'amount') - s(o, 'amount')), spentMonth: s(o, 'month') }; }
    // Money that goes into January: rows of "start" marked with carry (bank money minus card bills that are due).
    const carryOf = d => r2(sumBy(d.docs.start.filter(s => s.carry), s => Number(s.amount) || 0));
    function planMonths(d, rows) {
        const L = rows.filter(r => r.kind === 'line'), out = []; let run = carryOf(d);
        const val = (r, i) => { if (!r.months) return r.amount; const s = sumBy(r.months, x => x); return s ? r.year * r.months[i] / s : 0; };
        for (let i = 0; i < 12; i++) {
            const income = sumBy(L.filter(r => r.group === 'Income'), r => val(r, i)), big = L.filter(r => r.group !== 'Income' && r.months), usual = sumBy(L.filter(r => r.group !== 'Income' && !r.months), r => r.amount), dated = sumBy(big, r => val(r, i)), left = income - usual - dated; run += left;
            out.push({ month: `${d.year + 1}-${String(i + 1).padStart(2, '0')}`, income: r2(income), usual: r2(usual), dated: r2(dated), names: big.filter(r => val(r, i) >= 0.5).map(r => r.name).join(', '), left: r2(left), balance: r2(run) });
        }
        return out;
    }
    // Categories side by side for all loaded years (only years in the same currency can be compared).
    function compareYears(list) {
        const cats = new Map(); list.forEach(d => spendingBy(d.lines.filter(t => t.date.startsWith(d.year + '-')), 'category').forEach(c => { if (!cats.has(c.key)) cats.set(c.key, {}); cats.get(c.key)[d.year] = c.total; }));
        const last = Math.max(...list.map(d => d.year)); return [...cats].map(([category, years]) => ({ category, years })).sort((a, b) => (b.years[last] || 0) - (a.years[last] || 0));
    }
    // Used when the file has no own list.
    function feesOf(d) { return d.docs.fees.length ? d.docs.fees : d.lines.filter(t => t.type === 'Spending' && t.category === 'Bank fees').map(t => ({ date: t.date, account: t.account, fee: t.merchant, amount: r2(t.moneyOut - t.moneyIn), currency: t.currency, cause: t.details })); }
    function ledgerOf(d) { return d.docs.ledger.length ? d.docs.ledger : [...group(d.lines.filter(t => t.type === 'Family and friends'), t => t.merchant + '|' + t.currency)].map(([, R]) => ({ who: R[0].merchant, group: R[0].category, currency: R[0].currency, sent: r2(sumBy(R, t => t.moneyOut)), received: r2(sumBy(R, t => t.moneyIn)), net: r2(sumBy(R, t => t.moneyOut - t.moneyIn)), status: '', note: '' })); }

    root.SpendCore = { FORMAT, VERSION, INBOX, TYPES, CATEGORIES, SPECIAL, DOCS, TABLES, createTables, parseFile, checkFile, parseLoads, saveYear, dropYear, listYears, readYear, exportYear, setCategory, setPlan, answer, BLANK, filterLines, totals, spendingBy, monthsOf, inAndOut, accountsOf, balances, monthly, checks, planRows, planSums, planMonths, carryOf, compareYears, feesOf, ledgerOf, lineKey, r2, query, inTx: tx };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.SpendCore;
})(typeof window !== 'undefined' ? window : globalThis);
