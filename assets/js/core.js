/* core.js - pure logic (no DOM). Works in the browser (window.Core) and in Node (require) so it can be unit-tested.
 *  - date helpers (local calendar dates as ISO "YYYY-MM-DD" strings, never timezone math)
 *  - occurrence generation + derived status for payment commitments (based on startDate / endDate)
 *  - dashboard time windows + analytics
 *  - SQL builder for the Expense Log (filter / multi-column sort / pagination)
 *  - schema v8 (v6 / v7 files get the new columns when opened; anything older is rejected unchanged - the v6.0 build
 *    converts v4 / v5 files)
 *  - settings (key/value, validated)
 *  - validation
 */
(function (root) {
    'use strict';
    const SCHEMA_VERSION = 8;

    /* ------------------------------------------------------------------ schema */
    /* Schema v8 (v6 + events.endDate, the 'Note' kind and events.priority):
     *  - commitments.every        : repeat interval. Monthly + every 2 = every 2 months, Yearly + every 5 = every 5 years.
     *  - events.repeatUnit/Every  : None | Day | Week | Month | Year, every N. events.doneDate = the occurrence that was
     *                               ticked off (so a repeating task re-opens by itself for its next date).
     *  - events.endDate           : last day of a repeating series (empty = no end).
     *  - events.kind 'Note'       : free text without a date (title + notes only).
     *  - events.priority          : 0 normal, 1 yellow, 2 red. Higher sorts first.
     *  - ids are plain INTEGER PRIMARY KEY (the app assigns them). */
    const SCHEMA = {
        commitments:  { name: 'TEXT', category: 'TEXT', amount: 'REAL', currency: 'TEXT', frequency: 'TEXT', every: 'INTEGER', dueDay: 'INTEGER', dueMonth: 'INTEGER', startDate: 'TEXT', endDate: 'TEXT', method: 'TEXT', notes: 'TEXT', pausedMonth: 'TEXT', archived: 'INTEGER' },
        expense_logs: { actualDate: 'TEXT', commitmentDate: 'TEXT', commitmentId: 'INTEGER', category: 'TEXT', item: 'TEXT', amount: 'REAL', currency: 'TEXT', method: 'TEXT', notes: 'TEXT' },
        events:       { title: 'TEXT', kind: 'TEXT', eventDate: 'TEXT', repeatUnit: 'TEXT', repeatEvery: 'INTEGER', endDate: 'TEXT', doneDate: 'TEXT', notes: 'TEXT', priority: 'INTEGER' }
    };
    // "Not required this time": one row per skipped due date.
    const SKIPS_DDL = 'CREATE TABLE IF NOT EXISTS skips (commitmentId INTEGER NOT NULL, commitmentDate TEXT NOT NULL, PRIMARY KEY (commitmentId, commitmentDate)) WITHOUT ROWID';
    const SETTINGS_DDL = "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '') WITHOUT ROWID";
    const NULLABLE = new Set(['dueDay', 'dueMonth', 'endDate', 'commitmentDate', 'commitmentId', 'pausedMonth', 'doneDate']);
    const DEFAULTS = { currency: 'AED', frequency: 'Monthly', kind: 'Event', repeatUnit: 'None', every: 1, repeatEvery: 1 };
    const ENUMS = { frequency: ['Monthly', 'Yearly', 'One-Time'], kind: ['Event', 'Task', 'Note'], repeatUnit: ['None', 'Day', 'Week', 'Month', 'Year'] };
    const MAX_EVERY = 120;                                                    // longest repeat interval (months, years, days or weeks)
    // Only the Expense Log is queried with SQL; commitments and events are small and read whole, so they need no index.
    const INDEXES = [
        'CREATE INDEX IF NOT EXISTS idx_logs_actual ON expense_logs(actualDate)',
        'CREATE INDEX IF NOT EXISTS idx_logs_commitment ON expense_logs(commitmentId, commitmentDate)'
    ];
    const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    /* ------------------------------------------------------------------ numbers */
    const toInt = v => { if (v === '' || v === null || v === undefined) return null; const n = Number(v); return Number.isInteger(n) ? n : null; };
    const toMoney = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
    const addTo = (map, cur, amt) => { map[cur] = Math.round(((map[cur] || 0) + amt) * 100) / 100; };

    /* ------------------------------------------------------------------ dates (ISO strings, local calendar) */
    const pad2 = n => String(n).padStart(2, '0');
    const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const daysInMonth = (y, m) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
    const iso = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
    const isMonthKey = s => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
    const isISO = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
    const ymd = s => s.split('-').map(Number);
    const validISO = s => { if (!isISO(s)) return false; const [y, m, d] = ymd(s); return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m); };
    const todayISO = (d = new Date()) => iso(d.getFullYear(), d.getMonth() + 1, d.getDate());          // local, NOT toISOString()
    const monthKey = s => s.slice(0, 7);
    const monthStart = (y, m) => iso(y, m, 1);
    const monthEnd = (y, m) => iso(y, m, daysInMonth(y, m));
    const clampDay = (y, m, d) => Math.min(d, daysInMonth(y, m));
    const addMonths = (y, m, n) => { const t = y * 12 + (m - 1) + n; return [Math.floor(t / 12), (t % 12) + 1]; };
    const addDays = (s, n) => { const [y, m, d] = ymd(s); return todayISO(new Date(y, m - 1, d + n)); };
    const daysBetween = (a, b) => { const [ay, am, ad] = ymd(a), [by, bm, bd] = ymd(b); return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 864e5); };
    const fmtDate = s => { if (!validISO(s)) return s || '—'; const [y, m, d] = ymd(s); return `${d} ${MONTH_NAMES[m - 1]} ${y}`; };

    /* ------------------------------------------------------------------ occurrences & status */
    // Every due date of a commitment inside [from, to], clipped to the commitment's own [startDate, endDate].
    function occurrencesOf(c, from, to) {
        if (!validISO(c.startDate)) return [];
        const hasEnd = validISO(c.endDate);
        const lo = from > c.startDate ? from : c.startDate;
        const hi = (hasEnd && c.endDate < to) ? c.endDate : to;
        if (lo > hi) return [];
        if (c.frequency === 'One-Time') return (hasEnd && c.endDate >= lo && c.endDate <= hi) ? [c.endDate] : [];   // endDate IS the due date
        const day = toInt(c.dueDay), mon = toInt(c.dueMonth), every = everyOf(c);
        if (!(day >= 1 && day <= 31)) return [];
        const hasMon = mon >= 1 && mon <= 12, [sy, sm] = ymd(c.startDate);
        let step, anchor;                                                  // due in months t where (t - anchor) is a multiple of step
        if (c.frequency === 'Yearly') {
            if (!hasMon) return [];
            const first = iso(sy, mon, clampDay(sy, mon, day)) >= c.startDate ? sy : sy + 1;      // year of the first due date
            step = 12 * every; anchor = first * 12 + mon - 1;
        } else {                                                           // Monthly: every month, or every N months counted from dueMonth (else the start month)
            step = every; anchor = sy * 12 + (every > 1 && hasMon ? mon : sm) - 1;
        }
        const [ly, lm] = ymd(lo), [hy, hm] = ymd(hi), out = [];
        let t = ly * 12 + lm - 1; const last = hy * 12 + hm - 1;
        t += ((anchor - t) % step + step) % step;                         // first matching month at or after the range start
        for (; t <= last && out.length < 1200; t += step) {
            const y = Math.floor(t / 12), m = (t % 12) + 1;
            const d = iso(y, m, clampDay(y, m, day));
            if (d >= lo && d <= hi) out.push(d);
        }
        return out;
    }
    // Repeat interval of a commitment (1 = every month / every year).
    const everyOf = c => { const n = toInt(c.every); return n >= 1 && n <= MAX_EVERY ? n : 1; };
    // "Monthly", "Every 2 months", "Yearly", "Every 5 years", "One-Time"
    function frequencyLabel(c) {
        if (c.frequency === 'One-Time') return 'One-Time';
        const n = everyOf(c), yearly = c.frequency === 'Yearly';
        return n === 1 ? (yearly ? 'Yearly' : 'Monthly') : `Every ${n} ${yearly ? 'years' : 'months'}`;
    }
    const occKey = (id, date) => `${id}|${date}`;
    // A payment = expense-log row linked to (commitmentId, commitmentDate). That pair identifies the occurrence it settles.
    function buildPaidIndex(logs) {
        const m = new Map();
        logs.forEach(l => { if (toInt(l.commitmentId) && validISO(l.commitmentDate)) { const k = occKey(Number(l.commitmentId), l.commitmentDate); if (!m.has(k)) m.set(k, l); } });
        return m;
    }

    // Skipped ("not required this time") due dates: a Set of occKey(commitmentId, date). A real payment always wins over a skip.
    const NO_SKIPS = new Set();
    function buildSkipIndex(rows) {
        const s = new Set();
        (rows || []).forEach(r => { if (toInt(r.commitmentId) && validISO(r.commitmentDate)) s.add(occKey(Number(r.commitmentId), r.commitmentDate)); });
        return s;
    }

    /* Pause = "skip this month in the dashboard". It is stored as the month it applies to (YYYY-MM) and is only
     * active while that month is the current month, so it lapses by itself when the month rolls over.            */
    const pauseActive = (c, today) => isMonthKey(c.pausedMonth) && c.pausedMonth === monthKey(today);
    const isArchived = c => !!Number(c.archived);

    /* Derived status - never stored.
     *  Archived  : moved to the archive (excluded from every calculation until restored)
     *  Upcoming  : today < startDate, or nothing overdue and no due date in the current month (e.g. a Yearly
     *              commitment due in another month, the off-month of a Bi-Monthly one, a One-Time due later)
     *  Overdue   : at least one due date before today (inside start..end) has no linked payment (paused-month dates excluded)
     *  Completed : has an endDate and EVERY due date in start..end is paid (or the range has no due dates and has ended)
     *  Paused    : paused for the current month and this month still has an unpaid due date
     *  Paid      : nothing overdue and this month's due date(s) are all paid (cycle settled)
     *  Skipped   : like Paid, but this month's due date was marked "not required this time" instead of being paid
     *  Pending   : everything else (active, something still to pay now or later)                                      */
    function statusOf(c, paid, today, skips = NO_SKIPS) {
        const base = { status: 'Pending', missed: [], next: '', paidCount: 0, skippedCount: 0, total: 0, invalid: false, paused: false, pausedDue: [] };
        if (!validISO(c.startDate) || (c.endDate && (!validISO(c.endDate) || c.endDate < c.startDate))) return { ...base, invalid: true, status: isArchived(c) ? 'Archived' : 'Pending' };
        const finite = validISO(c.endDate);
        // ongoing: look far enough ahead to reach the next due date, even for "every 5 years" or a start date far away
        const horizon = finite ? c.endDate : addDays(today > c.startDate ? today : c.startDate, Math.max(400, everyOf(c) * (c.frequency === 'Yearly' ? 366 : 31) + 40));
        const occ = occurrencesOf(c, c.startDate, horizon);
        const isPaid = d => paid.has(occKey(c.id, d));
        const isSkipped = d => !isPaid(d) && skips.has(occKey(c.id, d));
        const settled = d => isPaid(d) || isSkipped(d);              // nothing left to do for this due date
        const pz = pauseActive(c, today), skip = d => pz && monthKey(d) === c.pausedMonth;
        const missed = occ.filter(d => d < today && !settled(d) && !skip(d));
        const nextUnpaid = occ.find(d => d >= today && !settled(d) && !skip(d)) || '';
        const thisMonth = occ.filter(d => monthKey(d) === monthKey(today));
        const pausedDue = pz ? thisMonth.filter(d => !settled(d)) : [];
        const r = { ...base, missed, next: missed[0] || nextUnpaid, paidCount: occ.filter(isPaid).length, skippedCount: occ.filter(isSkipped).length, total: finite ? occ.length : 0, paused: pz, pausedDue };
        if (isArchived(c)) return { ...r, status: 'Archived' };
        if (today < c.startDate) return { ...r, status: 'Upcoming', next: occ.find(d => !settled(d) && !skip(d)) || '' };      // first due date that is still open (one may be paid in advance)
        if (missed.length) return { ...r, status: 'Overdue' };
        if (finite && ((occ.length && occ.every(settled)) || (!occ.length && c.endDate < today))) return { ...r, status: 'Completed' };
        if (pausedDue.length) return { ...r, status: 'Paused' };
        if (thisMonth.length && thisMonth.every(settled)) return { ...r, status: thisMonth.some(isPaid) ? 'Paid' : 'Skipped' };
        if (!thisMonth.length) return { ...r, status: 'Upcoming' };          // nothing due this month: next due date is in a later month
        return r;
    }
    // Which due date should "Mark paid" settle? oldest missed one, else this month's, else the next upcoming one.
    // A pause is ignored here: paying a paused commitment settles the paused due date (the app resumes it first).
    function payTarget(c, paid, today, skips = NO_SKIPS) {
        const s = statusOf({ ...c, pausedMonth: '', archived: 0 }, paid, today, skips);
        if (s.invalid) return '';
        return s.missed[0] || s.next || '';
    }

    /* ------------------------------------------------------------------ dashboard windows */
    const RANGE_SPANS = { last3: [-2, 3], last6: [-5, 6], next3: [1, 3], next6: [1, 6], next12: [1, 12], ytd: true, rest: true };
    const RANGE_LABELS = { last3: 'Last 3 months', last6: 'Last 6 months', next3: 'Next 3 months', next6: 'Next 6 months', next12: 'Next 12 months', ytd: 'Year to date', rest: 'Rest of this year' };
    function makeWindow(sel, today) {
        const [ty, tm] = ymd(today), months = [];
        const push = (y, m) => months.push({ key: `${y}-${pad2(m)}`, y, m, label: `${MONTH_NAMES[m - 1]} ${y}`, start: monthStart(y, m), end: monthEnd(y, m) });
        let label = '', error = '';
        const mode = sel.mode || 'this';
        if (RANGE_SPANS[mode]) {
            const span = mode === 'ytd' ? [1 - tm, tm] : mode === 'rest' ? [0, 13 - tm] : RANGE_SPANS[mode];
            for (let i = 0; i < span[1]; i++) { const [y, m] = addMonths(ty, tm, span[0] + i); push(y, m); }
            label = RANGE_LABELS[mode] + (months.length > 1 ? ` (${months[0].label} – ${months[months.length - 1].label})` : ` (${months[0].label})`);
        } else if (mode === 'this' || mode === 'next' || mode === 'last') {
            const [y, m] = addMonths(ty, tm, mode === 'next' ? 1 : mode === 'last' ? -1 : 0); push(y, m);
            label = `${{ this: 'This month', next: 'Next month', last: 'Last month' }[mode]} (${months[0].label})`;
        } else if (mode === 'year') {
            const y = toInt(sel.year) || ty; for (let m = 1; m <= 12; m++) push(y, m); label = `Year ${y}`;
        } else {
            const fy = toInt(sel.fromY), fm = toInt(sel.fromM), ey = toInt(sel.toY), em = toInt(sel.toM);
            const n = (ey * 12 + em) - (fy * 12 + fm) + 1;
            if (![fy, fm, ey, em].every(Number.isInteger)) error = 'Choose a start and end month.';
            else if (n < 1) error = 'The end month must be the same as or after the start month.';
            else if (n > 36) error = 'Select at most 36 months.';
            else { for (let i = 0; i < n; i++) { const [y, m] = addMonths(fy, fm, i); push(y, m); } label = n === 1 ? months[0].label : `${months[0].label} – ${months[n - 1].label}`; }
        }
        if (error) { const [y, m] = [ty, tm]; push(y, m); label = months[0].label; }
        return { mode, months, start: months[0].start, end: months[months.length - 1].end, label, error };
    }
    function previousWindow(win) {
        const n = win.months.length, f = win.months[0], [y, m] = addMonths(f.y, f.m, -n), [ey, em] = addMonths(y, m, n - 1);
        return makeWindow({ mode: 'months', fromY: y, fromM: m, toY: ey, toM: em }, win.start);
    }
    // Selection that is one window earlier (dir -1) or later (+1). Years step by one year, everything else by the window length.
    function shiftSelection(win, dir) {
        const f = win.months[0], n = win.months.length;
        if (win.mode === 'year') return { mode: 'year', year: Math.min(2100, Math.max(1990, f.y + dir)) };
        const [y, m] = addMonths(f.y, f.m, dir * n), [ey, em] = addMonths(y, m, n - 1);
        if (y < 1990 || ey > 2100) return null;
        return { mode: 'months', fromY: y, fromM: m, toY: ey, toM: em };
    }
    const MODES = ['this', 'next', 'last', 'last3', 'last6', 'next3', 'next6', 'next12', 'rest', 'ytd', 'months', 'year'];
    // Never trust a stored selection: returns a safe selection object.
    function sanitizeSelection(sel, today) {
        const [ty, tm] = ymd(today), out = { mode: 'this', fromM: tm, fromY: ty, toM: tm, toY: ty, year: ty };
        if (!sel || typeof sel !== 'object' || !MODES.includes(sel.mode)) return out;
        out.mode = sel.mode;
        const ok = (v, lo, hi) => Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi;
        ['fromM', 'toM'].forEach(k => { if (ok(sel[k], 1, 12)) out[k] = Number(sel[k]); });
        ['fromY', 'toY', 'year'].forEach(k => { if (ok(sel[k], 1990, 2100)) out[k] = Number(sel[k]); });
        return out;
    }

    /* ------------------------------------------------------------------ analytics */
    // Archived commitments are skipped entirely. Unpaid due dates of a commitment paused for the current month are
    // left out of every total and returned separately (pausedOcc / pausedTotal) so the UI can say what was excluded.
    // Due dates marked "not required this time" are treated the same way (skippedOcc / skippedTotal): never required, never overdue.
    function analyze(commitments, logs, win, today, skips = NO_SKIPS) {
        const paid = buildPaidIndex(logs), occ = [], pausedOcc = [], pausedTotal = {}, skippedOcc = [], skippedTotal = {};
        let archivedCount = 0;
        commitments.forEach(c => {
            if (isArchived(c)) { archivedCount++; return; }
            const pz = pauseActive(c, today);
            occurrencesOf(c, win.start, win.end).forEach(date => {
                const log = paid.get(occKey(c.id, date)) || null;
                const o = { c, id: c.id, date, paid: !!log, log, overdue: !log && date < today, currency: c.currency || 'AED', amount: toMoney(c.amount), month: monthKey(date), paused: false, skipped: false };
                if (!log && skips.has(occKey(c.id, date))) { o.skipped = true; o.overdue = false; skippedOcc.push(o); addTo(skippedTotal, o.currency, o.amount); return; }
                if (pz && !log && o.month === c.pausedMonth) { o.paused = true; o.overdue = false; pausedOcc.push(o); addTo(pausedTotal, o.currency, o.amount); return; }
                occ.push(o);
            });
        });
        const byDate = (a, b) => a.date.localeCompare(b.date) || String(a.c.name).localeCompare(String(b.c.name));
        occ.sort(byDate); pausedOcc.sort(byDate); skippedOcc.sort(byDate);
        const required = {}, paidBy = {}, outstanding = {}, overdue = {}, actual = {}, category = {};
        const perKey = new Map(win.months.map(m => [m.key, { key: m.key, label: m.label, required: {}, actual: {} }]));      // one pass, no per-month filtering
        occ.forEach(o => {
            addTo(required, o.currency, o.amount);
            if (o.paid) addTo(paidBy, o.currency, o.amount); else addTo(outstanding, o.currency, o.amount);
            if (o.overdue) addTo(overdue, o.currency, o.amount);
            const pm = perKey.get(o.month); if (pm) addTo(pm.required, o.currency, o.amount);
        });
        let logCount = 0;
        logs.forEach(l => {
            if (!validISO(l.actualDate) || l.actualDate < win.start || l.actualDate > win.end) return;
            logCount++;
            const cur = l.currency || 'AED', amt = toMoney(l.amount), k = l.category || 'Uncategorized';
            addTo(actual, cur, amt); (category[k] = category[k] || {}); addTo(category[k], cur, amt);
            const pm = perKey.get(monthKey(l.actualDate)); if (pm) addTo(pm.actual, cur, amt);
        });
        return { occ, pausedOcc, pausedTotal, skippedOcc, skippedTotal, archivedCount, required, paid: paidBy, outstanding, overdue, actual, category, perMonth: [...perKey.values()], logCount, paidCount: occ.filter(o => o.paid).length, overdueCount: occ.filter(o => o.overdue).length };
    }
    // Spend of ONE currency: window vs the equally long previous window.
    // One month -> cumulative daily line; several months -> one point per month. Single pass over the logs.
    function trend(logs, win, prev, cur, today) {
        const byDay = new Map(), byMonth = new Map();
        logs.forEach(l => {
            if ((l.currency || 'AED') !== cur || !validISO(l.actualDate)) return;
            const a = toMoney(l.amount);
            byDay.set(l.actualDate, (byDay.get(l.actualDate) || 0) + a);
            const k = monthKey(l.actualDate); byMonth.set(k, (byMonth.get(k) || 0) + a);
        });
        const r2 = v => Math.round(v * 100) / 100, labels = [], a = [], b = [];
        if (win.months.length === 1) {
            const m = win.months[0], pm = prev.months[0], dm = daysInMonth(m.y, m.m), dp = daysInMonth(pm.y, pm.m), n = Math.max(dm, dp);
            let ca = 0, cb = 0;
            for (let d = 1; d <= n; d++) {
                labels.push(String(d));
                const da = iso(m.y, m.m, Math.min(d, dm)), db = iso(pm.y, pm.m, Math.min(d, dp));
                if (d <= dm) ca += byDay.get(da) || 0;
                if (d <= dp) cb += byDay.get(db) || 0;
                a.push(d > dm || da > today ? null : r2(ca));          // never draw the future of the running month
                b.push(d <= dp ? r2(cb) : null);
            }
        } else {
            win.months.forEach((m, i) => { labels.push(m.label); a.push(r2(byMonth.get(m.key) || 0)); b.push(prev.months[i] ? r2(byMonth.get(prev.months[i].key) || 0) : null); });
        }
        const sumRange = w => { let s = 0; w.months.forEach(m => { s += byMonth.get(m.key) || 0; }); return s; };
        const curTotal = r2(sumRange(win)), prevTotal = r2(sumRange(prev));
        return { labels, current: a, previous: b, curTotal, prevTotal, delta: r2(curTotal - prevTotal), pct: prevTotal ? ((curTotal - prevTotal) / prevTotal) * 100 : null };
    }
    /* "Where the money went / will go" for ONE currency and the selected window.
     *  actual      : Expense Log rows dated inside the window (money that really went out)
     *  planned     : every counted due date in the window, split into paid / still to pay
     *  outstanding : due dates in the window that are still unpaid (future money)
     *  projected   : actual spend + what is still to pay in the window (spent so far + still coming)
     * `an` is the result of analyze() for the same window, so paused and archived commitments are already excluded.
     * Rows carry `a` (spent / paid) and `o` (still to pay) so the UI can draw a two-part bar. Beyond `top` rows fold into "Other". */
    const BREAKDOWN_MODES = ['actual', 'planned', 'outstanding', 'projected'];
    function breakdownMode(mode, win, today) {
        if (BREAKDOWN_MODES.includes(mode)) return mode;
        return win.end < today ? 'actual' : win.start > today ? 'outstanding' : 'projected';         // "auto"
    }
    function moneyBreakdown(an, logs, win, cur, mode, group = 'category', top = 8) {
        const m = new Map(); let spent = 0, due = 0;
        const label = (v, dflt) => String(v || '').trim() || dflt;
        const keyLog = l => group === 'item' ? label(l.item, 'Untitled') : label(l.category, 'Uncategorized');
        const keyOcc = o => group === 'item' ? label(o.c.name, 'Untitled') : label(o.c.category, 'General');   // "General" = what Mark paid logs for an empty category
        const add = (k, a, o) => { const e = m.get(k) || { cat: k, a: 0, o: 0, count: 0 }; e.a += a; e.o += o; e.count++; m.set(k, e); spent += a; due += o; };
        if (mode === 'actual' || mode === 'projected') logs.forEach(l => {
            if ((l.currency || 'AED') !== cur || !validISO(l.actualDate) || l.actualDate < win.start || l.actualDate > win.end) return;
            add(keyLog(l), toMoney(l.amount), 0);
        });
        if (mode === 'planned') an.occ.forEach(o => { if (o.currency === cur) add(keyOcc(o), o.paid ? o.amount : 0, o.paid ? 0 : o.amount); });
        if (mode === 'outstanding' || mode === 'projected') an.occ.forEach(o => { if (o.currency === cur && !o.paid) add(keyOcc(o), 0, o.amount); });
        const total = spent + due;
        let rows = [...m.values()].map(e => ({ ...e, total: e.a + e.o })).sort((x, y) => y.total - x.total || x.cat.localeCompare(y.cat));
        if (rows.length > top) {
            const rest = rows.slice(top - 1), sum = k => rest.reduce((s, r) => s + r[k], 0);
            rows = [...rows.slice(0, top - 1), { cat: 'Other', a: sum('a'), o: sum('o'), total: sum('total'), count: sum('count'), folded: rest.length }];
        }
        return { mode, group, total: toMoney(total), spent: toMoney(spent), due: toMoney(due), rows: rows.map(r => ({ ...r, a: toMoney(r.a), o: toMoney(r.o), total: toMoney(r.total), share: total ? r.total / total : 0 })) };
    }

    /* ------------------------------------------------------------------ events */
    /* An event / task has a first date and an optional repeat: every N days, weeks, months or years.
     * Month and year repeats keep the day of the first date (31st -> last day of shorter months, 29 Feb -> 28 Feb). */
    const repeatOf = e => ENUMS.repeatUnit.includes(e.repeatUnit) && e.repeatUnit !== 'None' ? e.repeatUnit : '';
    const repeatEvery = e => { const n = toInt(e.repeatEvery); return n >= 1 && n <= MAX_EVERY ? n : 1; };
    function eventOccurrence(e, k) {                    // k-th date of the series (0 = the first date)
        const unit = repeatOf(e), n = repeatEvery(e) * k;
        if (!unit || !k) return e.eventDate;
        if (unit === 'Day') return addDays(e.eventDate, n);
        if (unit === 'Week') return addDays(e.eventDate, 7 * n);
        const [y, m, d] = ymd(e.eventDate), [yy, mm] = addMonths(y, m, unit === 'Year' ? 12 * n : n);
        return iso(yy, mm, clampDay(yy, mm, d));
    }
    // Priority colour of an event / task / note: 0 normal, 1 yellow, 2 red.
    const PRIORITIES = ['Normal', 'Yellow', 'Red'];
    const priorityOf = e => { const n = toInt(e.priority); return n === 1 || n === 2 ? n : 0; };
    // Last day of a repeating series ('' = it never ends). A one-off item has no series, so its end date is ignored.
    const seriesEnd = e => repeatOf(e) && validISO(e.endDate) ? e.endDate : '';
    // cur   = the date this event / task is "about" now: its latest date up to today (the first date while that is still ahead)
    // next  = the date after cur ('' when it does not repeat, or the series ends before it)
    // ended = a repeating series whose end date has passed
    function eventDates(e, today) {
        if (e.kind === 'Note' || !validISO(e.eventDate)) return { cur: '', next: '', ended: false };
        const unit = repeatOf(e), end = seriesEnd(e);
        if (!unit) return { cur: e.eventDate, next: '', ended: false };
        const limit = end && end < today ? end : today;                      // never look past the end of the series
        let k = 0;
        if (e.eventDate < limit) {
            const n = repeatEvery(e), days = daysBetween(e.eventDate, limit), [y, m] = ymd(e.eventDate), [ty, tm] = ymd(limit);
            k = unit === 'Day' ? Math.floor(days / n) : unit === 'Week' ? Math.floor(days / (7 * n)) : Math.floor(((ty * 12 + tm) - (y * 12 + m)) / (unit === 'Year' ? 12 * n : n));
            while (k > 0 && eventOccurrence(e, k) > limit) k--;              // month / year estimate can be one step ahead
            while (eventOccurrence(e, k + 1) <= limit) k++;
        }
        const next = eventOccurrence(e, k + 1);
        return { cur: eventOccurrence(e, k), next: end && next > end ? '' : next, ended: !!end && end < today };
    }
    // A task is done when its current date was ticked off. A repeating task re-opens by itself when its next date arrives.
    function eventDone(e, today) {
        if (e.kind !== 'Task' || !validISO(e.doneDate)) return false;
        return !repeatOf(e) || e.doneDate >= eventDates(e, today).cur;
    }
    // The date to show: the coming one for events, the open one for tasks (the next one once the current is done).
    function nextEventDate(e, today) {
        const { cur, next } = eventDates(e, today);
        if (!cur) return '';
        if (e.kind === 'Task') return eventDone(e, today) && next ? next : cur;
        return cur >= today || !next ? cur : next;
    }
    /* Note      : free text, no date
     * Ended     : a repeating series whose end date has passed (a task that was ticked on its last date shows Done)
     * Tasks     : Done / Overdue / Due today / Open          Events: Today / Upcoming / Past                       */
    function eventState(e, today) {
        if (e.kind === 'Note') return 'Note';
        const n = nextEventDate(e, today), ended = eventDates(e, today).ended;
        if (e.kind === 'Task') return eventDone(e, today) ? 'Done' : ended ? 'Ended' : (n && n < today ? 'Overdue' : n === today ? 'Due today' : 'Open');
        if (!n) return 'No date';
        return ended ? 'Ended' : n === today ? 'Today' : (n < today ? 'Past' : 'Upcoming');
    }
    // Nothing left to do or to wait for: done tasks, ended series, events that are over.
    const eventClosed = (e, today) => ['Done', 'Ended', 'Past'].includes(eventState(e, today));
    // "Does not repeat", "Every day", "Every 2 weeks until 31 Dec 2026"
    function repeatLabel(e) {
        const unit = repeatOf(e), n = repeatEvery(e), end = seriesEnd(e);
        if (!unit) return 'Does not repeat';
        return (n === 1 ? 'Every ' + unit.toLowerCase() : `Every ${n} ${unit.toLowerCase()}s`) + (end ? ' until ' + fmtDate(end) : '');
    }

    /* ------------------------------------------------------------------ CSV (reading; used by the bulk import of events) */
    // RFC 4180-style: quoted fields may hold commas, quotes ("") and line breaks. Also accepts ; or tab as the separator.
    function parseCSV(text) {
        let t = String(text || '').replace(/^\uFEFF/, '');
        const first = t.split(/\r?\n/, 1)[0] || '', count = ch => { let n = 0, q = false; for (const c of first) { if (c === '"') q = !q; else if (c === ch && !q) n++; } return n; };
        const sep = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
        const rows = []; let row = [], cell = '', q = false;
        for (let i = 0; i < t.length; i++) {
            const c = t[i];
            if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
            else if (c === '"' && cell === '') q = true;
            else if (c === sep) { row.push(cell); cell = ''; }
            else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); cell = ''; rows.push(row); row = []; }
            else cell += c;
        }
        if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
        return rows.filter(r => r.some(v => String(v).trim() !== ''));
    }
    // Dates typed by hand or re-saved by a spreadsheet: 2026-11-15, 15/11/2026, 15-11-2026, 15.11.2026, 15 Nov 2026.
    // Slash / dash / dot dates are read day first (15/11/2026); a month above 12 is swapped so 11/15/2026 also works.
    function parseDate(v) {
        const t = String(v ?? '').trim(); if (!t) return '';
        let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(t);
        if (m) { const d = iso(+m[1], +m[2], +m[3]); return validISO(d) ? d : null; }
        m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
        if (m) { let dd = +m[1], mm = +m[2]; if (mm > 12 && dd <= 12) [dd, mm] = [mm, dd]; const d = iso(+m[3], mm, dd); return validISO(d) ? d : null; }
        m = /^(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s,-]+(\d{4})$/.exec(t);
        if (m) { const mi = MONTH_NAMES.findIndex(x => x.toLowerCase() === m[2].toLowerCase()); const d = mi >= 0 ? iso(+m[3], mi + 1, +m[1]) : ''; return validISO(d) ? d : null; }
        return null;                                                          // not a date this app can read
    }
    /* Turns a CSV into event / task / note rows. The first line names the columns (any order, extra columns ignored):
     *   Title*, Kind (Event | Task | Note), Date* (not for notes), Repeat (None | Day | Week | Month | Year), Every (number),
     *   End date, Priority (Normal | Yellow | Red), Notes.   "Repeat" also accepts daily / weekly / monthly / yearly and "Every 2 weeks".
     * Returns { rows, skipped: [{ line, reason }] }. Nothing is written here. */
    const EVENT_CSV_COLUMNS = ['Title', 'Kind', 'Date', 'Repeat', 'Every', 'End date', 'Priority', 'Notes'];
    function eventsFromCSV(text) {
        const data = parseCSV(text), out = { rows: [], skipped: [] };
        if (!data.length) { out.skipped.push({ line: 1, reason: 'The file is empty' }); return out; }
        const norm = v => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
        const head = data[0].map(norm), col = (...names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
        const iTitle = col('title', 'name', 'event', 'task'), iKind = col('kind', 'type'), iDate = col('date', 'eventdate', 'firstdate', 'startdate'), iRep = col('repeat', 'repeats', 'repeatunit', 'frequency'),
            iEvery = col('every', 'repeatevery', 'interval'), iEnd = col('enddate', 'end', 'until'), iNotes = col('notes', 'note', 'details', 'text'), iPrio = col('priority', 'colour', 'color', 'flag');
        const PRIO = { '': 0, normal: 0, none: 0, low: 0, yellow: 1, medium: 1, amber: 1, red: 2, high: 2, urgent: 2, important: 2 };
        if (iTitle < 0) { out.skipped.push({ line: 1, reason: 'The first line must name the columns and include "Title"' }); return out; }
        const UNITS = { none: 'None', no: 'None', '': 'None', doesnotrepeat: 'None', day: 'Day', days: 'Day', daily: 'Day', everyday: 'Day', week: 'Week', weeks: 'Week', weekly: 'Week', month: 'Month', months: 'Month', monthly: 'Month', year: 'Year', years: 'Year', yearly: 'Year', annual: 'Year', annually: 'Year' };
        data.slice(1).forEach((r, k) => {
            const line = k + 2, get = i => (i >= 0 && r[i] !== undefined ? String(r[i]).trim() : ''), bad = reason => out.skipped.push({ line, reason });
            const title = get(iTitle); if (!title) return bad('No title');
            const kindRaw = norm(get(iKind)), kind = kindRaw === 'task' || kindRaw === 'todo' ? 'Task' : kindRaw === 'note' ? 'Note' : kindRaw === 'event' ? 'Event' : kindRaw === '' ? 'Task' : null;      // no kind given: a task, like a new row
            if (!kind) return bad(`Unknown kind "${get(iKind)}" (use Event, Task or Note)`);
            const pr = /^[012]$/.test(get(iPrio)) ? +get(iPrio) : PRIO[norm(get(iPrio))]; if (pr === undefined) return bad(`Unknown priority "${get(iPrio)}" (use Normal, Yellow or Red)`);
            const row = { title: title.slice(0, 200), kind, eventDate: '', repeatUnit: 'None', repeatEvery: 1, endDate: '', doneDate: '', notes: get(iNotes), priority: pr };
            if (kind !== 'Note') {
                const d = parseDate(get(iDate)); if (!d) return bad(get(iDate) ? `Cannot read the date "${get(iDate)}"` : 'No date');
                row.eventDate = d;
                let rep = get(iRep), every = get(iEvery);
                const m = /^every\s+(\d+)\s+([a-z]+)/i.exec(rep); if (m) { every = every || m[1]; rep = m[2]; } else rep = rep.replace(/^every\s+/i, '');
                const unit = UNITS[norm(rep)]; if (!unit) return bad(`Unknown repeat "${get(iRep)}" (use None, Day, Week, Month or Year)`);
                row.repeatUnit = unit;
                if (unit !== 'None') {
                    const n = every === '' ? 1 : toInt(every); if (!(n >= 1 && n <= MAX_EVERY)) return bad(`"Every" must be a whole number from 1 to ${MAX_EVERY}`);
                    row.repeatEvery = n;
                    const end = parseDate(get(iEnd)); if (end === null) return bad(`Cannot read the end date "${get(iEnd)}"`);
                    if (end && end < d) return bad('The end date is before the date');
                    row.endDate = end;
                }
            }
            out.rows.push(row);
        });
        return out;
    }

    /* ------------------------------------------------------------------ Expense-log SQL (parameterised) */
    const escLike = s => String(s).replace(/[\\%_]/g, '\\$&');
    const SORT_COLS = {
        actualDate: 'actualDate', commitmentDate: '(commitmentDate IS NULL), commitmentDate', item: 'item COLLATE NOCASE',
        category: 'category COLLATE NOCASE', amount: 'amount', currency: 'currency', method: 'method COLLATE NOCASE', linked: '(commitmentId IS NULL)'
    };
    function buildLogQuery(f = {}, sorts = [], page = {}) {
        const w = [], p = [], eq = (col, v) => { if (v && v !== 'All') { w.push(`${col} = ?`); p.push(v); } };
        if (f.q && String(f.q).trim()) { const like = '%' + escLike(String(f.q).trim()) + '%'; w.push("(item LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\')"); p.push(like, like, like); }
        if (validISO(f.actualFrom)) { w.push('actualDate >= ?'); p.push(f.actualFrom); }
        if (validISO(f.actualTo)) { w.push('actualDate <= ?'); p.push(f.actualTo); }
        if (validISO(f.commitFrom)) { w.push('commitmentDate >= ?'); p.push(f.commitFrom); }
        if (validISO(f.commitTo)) { w.push('commitmentDate <= ?'); p.push(f.commitTo); }
        eq('category', f.category); eq('currency', f.currency); eq('method', f.method);
        if (f.link === 'linked') w.push('commitmentId IS NOT NULL'); else if (f.link === 'unlinked') w.push('commitmentId IS NULL');
        if (f.minAmt !== '' && f.minAmt != null && Number.isFinite(Number(f.minAmt))) { w.push('amount >= ?'); p.push(Number(f.minAmt)); }
        if (f.maxAmt !== '' && f.maxAmt != null && Number.isFinite(Number(f.maxAmt))) { w.push('amount <= ?'); p.push(Number(f.maxAmt)); }
        const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
        const order = sorts.filter(s => s && SORT_COLS[s.col]).slice(0, 3).map(s => {
            const dir = s.dir === 'desc' ? 'DESC' : 'ASC', expr = SORT_COLS[s.col];
            return s.col === 'commitmentDate' ? `(commitmentDate IS NULL), commitmentDate ${dir}` : `${expr} ${dir}`;
        });
        order.push('id DESC');
        const size = Math.min(Math.max(toInt(page.size) || 25, 1), 500), offset = Math.max(toInt(page.offset) || 0, 0);
        return {
            sql: `SELECT id FROM expense_logs ${where} ORDER BY ${order.join(', ')} LIMIT ? OFFSET ?`, params: [...p, size, offset],
            countSql: `SELECT COUNT(*) AS n FROM expense_logs ${where}`, totalsSql: `SELECT currency, ROUND(SUM(amount), 2) AS total FROM expense_logs ${where} GROUP BY currency`, filterParams: p
        };
    }
    function queryAll(db, sql, params = []) {
        const st = db.prepare(sql), out = [];
        try { st.bind(params); while (st.step()) out.push(st.getAsObject()); } finally { st.free(); }
        return out;
    }

    /* ------------------------------------------------------------------ DB: schema */
    const rowsOf = (db, sql) => { const r = db.exec(sql); return r.length ? r[0].values.map(v => Object.fromEntries(r[0].columns.map((c, i) => [c, v[i]]))) : []; };
    const listTables = db => rowsOf(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map(r => r.name);
    const getVersion = db => Number(rowsOf(db, 'PRAGMA user_version')[0].user_version) || 0;
    const colDDL = (c, ty) => `${c} ${ty}` + (NULLABLE.has(c) ? '' : ` NOT NULL DEFAULT ${ty === 'TEXT' ? `'${DEFAULTS[c] ?? ''}'` : (DEFAULTS[c] ?? 0)}`);
    const tableDDL = t => `CREATE TABLE IF NOT EXISTS ${t} (id INTEGER PRIMARY KEY, ${Object.entries(SCHEMA[t]).map(([c, ty]) => colDDL(c, ty)).join(', ')})`;
    function createSchema(db) {
        Object.keys(SCHEMA).forEach(t => db.run(tableDDL(t)));
        db.run(SETTINGS_DDL);
        db.run(SKIPS_DDL);
        INDEXES.forEach(s => db.run(s));
    }
    const INS = t => `INSERT INTO ${t} (id, ${Object.keys(SCHEMA[t]).join(', ')}) VALUES (${['?'].concat(Object.keys(SCHEMA[t]).map(() => '?')).join(', ')})`;
    const UPSERT = t => INS(t).replace(/^INSERT/, 'INSERT OR REPLACE');
    // Turns an in-memory row into safe DB values (never throws, so a half-edited row can always be saved)
    function dbValues(table, r) {
        if (table === 'events' && r.kind === 'Note') r = { ...r, eventDate: '', repeatUnit: 'None', repeatEvery: 1, endDate: '', doneDate: '' };      // a note has no date
        const vals = [toInt(r.id)];
        for (const [c, ty] of Object.entries(SCHEMA[table])) {
            let v = r[c];
            if (ty === 'REAL') v = Math.max(0, toMoney(v));
            else if (ty === 'INTEGER') {
                v = c === 'archived' ? (Number(v) ? 1 : 0) : toInt(v);
                if ((c === 'every' || c === 'repeatEvery') && !(v >= 1 && v <= MAX_EVERY)) v = 1;
                if (c === 'priority') v = priorityOf({ priority: v });
                if (c === 'dueDay' && !(v >= 1 && v <= 31)) v = null;
                if (c === 'dueMonth' && !(v >= 1 && v <= 12)) v = null;
                if (c === 'commitmentId' && !(v > 0)) v = null;
            } else {
                v = (v === null || v === undefined) ? '' : String(v);
                if (c === 'pausedMonth' && !isMonthKey(v)) v = '';
                if (c === 'doneDate' && !validISO(v)) v = '';
                if (ENUMS[c] && !ENUMS[c].includes(v)) v = DEFAULTS[c];
                if (NULLABLE.has(c) && v === '') v = null;
                else if (v === '' && DEFAULTS[c] && c !== 'category') v = DEFAULTS[c];
            }
            vals.push(v);
        }
        return vals;
    }
    function inTx(db, fn) { db.run('BEGIN'); try { const r = fn(); db.run('COMMIT'); return r; } catch (e) { try { db.run('ROLLBACK'); } catch (_) { } throw e; } }

    // Small in-place steps between neighbouring formats (v4 / v5 files still need the v6.0 build). Each runs in a transaction.
    const UPGRADES = {
        6: db => { if (!rowsOf(db, 'PRAGMA table_info(events)').some(r => r.name === 'endDate')) db.run('ALTER TABLE events ADD COLUMN endDate TEXT'); },      // v7: end date of a repeating event / task
        7: db => { if (!rowsOf(db, 'PRAGMA table_info(events)').some(r => r.name === 'priority')) db.run('ALTER TABLE events ADD COLUMN priority INTEGER NOT NULL DEFAULT 0'); }      // v8: priority colour
    };
    // Opens a tracker database. Empty -> fresh. Current -> checked (missing optional tables / indexes are added).
    // One format behind -> the new column is added. Anything else is rejected and NOT changed.
    function ensureSchema(db) {
        const tables = listTables(db), fail = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
        let ver = getVersion(db), from;
        if (ver > SCHEMA_VERSION) throw fail('NEWER_SCHEMA', `This database was created by a newer app version (schema ${ver}). Reload the app to update it, then try again.`);
        if (!ver && !tables.length) { inTx(db, () => { createSchema(db); db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`); }); return { fresh: true }; }
        if (ver < SCHEMA_VERSION && !UPGRADES[ver]) throw fail('OLD_SCHEMA', `This database is in an older format (schema ${ver}), which this version no longer converts. Open it once in app version 6.0, export it, and import that file here.`);
        if (ver < SCHEMA_VERSION) {
            if (!['commitments', 'expense_logs', 'events'].every(t => tables.includes(t))) throw fail('BAD_SCHEMA', 'This database is missing one of its tables.');
            from = ver;
            inTx(db, () => { while (ver < SCHEMA_VERSION) { UPGRADES[ver](db); ver++; } db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`); });
        }
        for (const [t, cols] of Object.entries(SCHEMA)) {
            if (!tables.includes(t)) throw fail('BAD_SCHEMA', `This database is missing the "${t}" table.`);
            const have = rowsOf(db, `PRAGMA table_info(${t})`).map(r => r.name), miss = Object.keys(cols).filter(c => !have.includes(c));
            if (miss.length) throw fail('BAD_SCHEMA', `Table "${t}" is missing column(s): ${miss.join(', ')}.`);
        }
        createSchema(db);
        return from ? { fresh: false, upgradedFrom: from } : { fresh: false };
    }

    /* ------------------------------------------------------------------ settings (stored in the database, validated on read and write) */
    const fileName = v => typeof v === 'string' && v.length <= 255 && !/[\u0000-\u001f\u007f]/.test(v);
    const SETTINGS = {
        autoSave: { def: '0', ok: v => v === '0' || v === '1' },                       // off by default
        theme: { def: 'system', ok: v => ['system', 'light', 'dark'].includes(v) },     // system = follow prefers-color-scheme
        dbName: { def: '', ok: fileName },                                              // file this data was last imported from
        lastExport: { def: '', ok: fileName },                                          // file name of the last Export DB
        exportPending: { def: '0', ok: v => v === '0' || v === '1' },                   // 1 = data changed since the last export / import
        spendInbox: { def: '', ok: v => v === '' || (v.length <= 20000 && isJSONObject(v)) },         // which yearly spending files were already loaded (see SPENDING.md)
        claudeInbox: { def: '', ok: v => v === '' || (v.length <= 200000 && isJSONObject(v)) }       // which Claude changes were already handled (see CLAUDE_CHANGES.md)
    };
    function isJSONObject(v) { try { const o = JSON.parse(v); return !!o && typeof o === 'object' && !Array.isArray(o); } catch (e) { return false; } }
    function readSettings(db) {
        const out = Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.def]));
        try { rowsOf(db, 'SELECT key, value FROM settings').forEach(r => { const s = SETTINGS[r.key], v = String(r.value); if (s && s.ok(v)) out[r.key] = v; }); } catch (e) { /* no settings table yet -> defaults */ }
        return out;
    }
    function writeSetting(db, key, value) {
        const s = SETTINGS[key], v = String(value);
        if (!s || !s.ok(v)) throw new Error(`Invalid setting ${key}=${v}`);
        db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, v]);
    }

    /* ------------------------------------------------------------------ Claude changes inbox (format: CLAUDE_CHANGES.md)
     * Claude writes claude_changes.json next to the backup in OneDrive. The app reads it, checks every change, and applies
     * the good ones to the events table in ONE transaction, together with the list of change ids it has handled (stored in
     * the database itself, so it travels with the backup and no change is applied twice, on any device).
     * Events: add an event / task / note, change fields of one, tick a task done or open.
     * Pay (format 2): add a commitment, change its amount / due date / notes, mark one due date paid (adds the same
     * Expense Log row as "Mark paid") or not required (same as "Skip"). It never deletes anything. */
    const INBOX = { file: 'claude_changes.json', resultFile: 'claude_changes_result.json', format: 2, formats: [1, 2], maxBytes: 256 * 1024, maxChanges: 200, maxIds: 1000, maxLog: 300, maxNotes: 5000 };
    const INBOX_ID = /^[A-Za-z0-9._:-]{1,64}$/, INBOX_KEYS = ['id', 'op', 'table', 'rowId', 'date', 'fields', 'expect', 'why'];
    const INBOX_OPS = { events: ['add', 'update', 'done', 'undone'], commitments: ['add', 'update', 'paid', 'skip'] };
    const INBOX_FIELDS = { title: 'text', kind: 'text', eventDate: 'text', repeatUnit: 'text', repeatEvery: 'int', endDate: 'text', notes: 'text', priority: 'int' };
    // Pay: what an add may set, what an update may change (amount, due date, notes), what "expect" may check, what "paid" may set.
    const PAY_ADD = { name: 'text', category: 'text', amount: 'num', currency: 'cur', frequency: 'text', every: 'int', dueDay: 'intn', dueMonth: 'intn', startDate: 'text', endDate: 'text', method: 'text', notes: 'text' };
    const PAY_UPDATE = ['amount', 'dueDay', 'dueMonth', 'endDate', 'notes'];
    const PAY_EXPECT = [...Object.keys(PAY_ADD), 'pausedMonth', 'archived'];
    const PAID_FIELDS = { actualDate: 'text', amount: 'num', method: 'text', notes: 'text' };
    const isPlainObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);       // so keys like "constructor" are never taken for a field
    // Whole-file checks. Any problem here rejects the file as a whole and nothing is applied.
    function parseInbox(text) {
        if (text === null || text === undefined) return { missing: true, changes: [] };
        text = String(text).replace(/^\ufeff/, '');
        if (!text.trim()) return { changes: [] };
        if (text.length > INBOX.maxBytes) return { error: `the file is too large (max ${INBOX.maxBytes} bytes)` };
        let doc; try { doc = JSON.parse(text); } catch (e) { return { error: 'the file is not valid JSON (' + e.message + ')' }; }
        if (!isPlainObj(doc)) return { error: 'the file must hold one JSON object' };
        if (!INBOX.formats.includes(doc.format)) return { error: `"format" must be ${INBOX.formats.join(' or ')}` };
        if (!Array.isArray(doc.changes)) return { error: '"changes" must be a list' };
        if (doc.changes.length > INBOX.maxChanges) return { error: `too many changes (max ${INBOX.maxChanges})` };
        const seen = new Set();
        for (let i = 0; i < doc.changes.length; i++) {
            const c = doc.changes[i];
            if (!isPlainObj(c)) return { error: `change ${i + 1} is not an object` };
            if (typeof c.id !== 'string' || !INBOX_ID.test(c.id)) return { error: `change ${i + 1} has a missing or invalid "id"` };
            if (seen.has(c.id)) return { error: `the id "${c.id}" is used twice` };
            seen.add(c.id);
            if (doc.format === 1 && c.table !== undefined && c.table !== 'events') return { error: `change "${c.id}": pay changes need "format": 2` };
        }
        return { changes: doc.changes };
    }
    function readInboxLog(db) {
        let o = {}; try { o = JSON.parse(readSettings(db).claudeInbox || '{}'); } catch (e) { o = {}; }
        return { ids: Array.isArray(o.ids) ? o.ids.filter(x => typeof x === 'string') : [], log: Array.isArray(o.log) ? o.log.filter(isPlainObj) : [] };
    }
    // Adds the handled changes of another copy to this database (used when an older copy is restored).
    function mergeInboxLog(db, from) {
        const own = readInboxLog(db), has = new Set(own.ids), ids = [...from.ids.filter(id => !has.has(id)), ...own.ids], logged = new Set(own.log.map(r => r.id));
        if (ids.length === own.ids.length) return;
        writeSetting(db, 'claudeInbox', JSON.stringify({ ids: ids.slice(-INBOX.maxIds), log: [...own.log, ...from.log.filter(r => !logged.has(r.id))].slice(-INBOX.maxLog) }));
    }
    const evRow = r => { const o = {}; for (const k in r) o[k] = r[k] === null ? '' : r[k]; o.repeatUnit = ENUMS.repeatUnit.includes(o.repeatUnit) ? o.repeatUnit : 'None'; o.repeatEvery = toInt(o.repeatEvery) || 1; o.endDate = validISO(o.endDate) ? o.endDate : ''; o.doneDate = validISO(o.doneDate) ? o.doneDate : ''; o.priority = priorityOf(o); return o; };
    // Same duplicate test as the CSV import: kind, title, date, repeat and (for notes) the text.
    const eventKey = r => [r.kind, String(r.title).trim().toLowerCase(), r.eventDate || '', r.repeatUnit, r.repeatEvery, r.endDate || '', r.kind === 'Note' ? String(r.notes || '').trim() : ''].join('|');
    const sameVal = (a, b) => String(a ?? '') === String(b ?? '');
    // Checks the "fields" of an add / update. Returns an error text, or '' when they are fine.
    function checkInboxFields(f) {
        if (!isPlainObj(f) || !Object.keys(f).length) return '"fields" must list at least one field';
        for (const [k, v] of Object.entries(f)) {
            const ty = own(INBOX_FIELDS, k) ? INBOX_FIELDS[k] : '';
            if (!ty) return `the field "${k}" cannot be set`;
            if (ty === 'int' && !(Number.isInteger(v))) return `"${k}" must be a whole number`;
            if (ty === 'text' && typeof v !== 'string') return `"${k}" must be text`;
        }
        if ('priority' in f && ![0, 1, 2].includes(f.priority)) return '"priority" must be 0, 1 or 2';
        if ('notes' in f && f.notes.length > INBOX.maxNotes) return `"notes" is too long (max ${INBOX.maxNotes})`;
        if ('endDate' in f && f.endDate !== '' && !validISO(f.endDate)) return '"endDate" must be a date like 2027-01-31, or empty';
        return '';
    }
    // Checks typed fields against a spec. Returns an error text, or '' when they are fine.
    function checkTyped(f, spec, allowed) {
        if (!isPlainObj(f) || !Object.keys(f).length) return '"fields" must list at least one field';
        for (const [k, v] of Object.entries(f)) {
            const ty = own(spec, k) ? spec[k] : '';
            if (!ty || (allowed && !allowed.includes(k))) return `the field "${k}" cannot be set`;
            if (ty === 'text' && typeof v !== 'string') return `"${k}" must be text`;
            if (ty === 'int' && !Number.isInteger(v)) return `"${k}" must be a whole number`;
            if (ty === 'intn' && !(v === null || Number.isInteger(v))) return `"${k}" must be a whole number or null`;
            if (ty === 'num' && !(typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1e12)) return `"${k}" must be a number above 0`;
            if (ty === 'cur' && !(typeof v === 'string' && /^[A-Z]{3}$/.test(v))) return `"${k}" must be a 3-letter code like AED`;
            if (ty === 'text' && k === 'notes' && v.length > INBOX.maxNotes) return `"notes" is too long (max ${INBOX.maxNotes})`;
            if (ty === 'text' && k !== 'notes' && v.length > 100) return `"${k}" is too long (max 100)`;
        }
        if ('endDate' in f && f.endDate !== '' && !validISO(f.endDate)) return '"endDate" must be a date like 2027-01-31, or empty';
        if ('actualDate' in f && !validISO(f.actualDate)) return '"actualDate" must be a date like 2027-01-31';
        return '';
    }
    // A commitment as the app holds it in memory (same clean-up as loading).
    const payRow = r => { const o = {}; for (const k in r) o[k] = r[k] === null ? '' : r[k]; o.amount = toMoney(o.amount); o.every = everyOf(o); o.dueDay = toInt(o.dueDay) ?? ''; o.dueMonth = toInt(o.dueMonth) ?? ''; o.pausedMonth = isMonthKey(o.pausedMonth) ? o.pausedMonth : ''; o.archived = Number(o.archived) ? 1 : 0; return o; };
    const payKey = r => [String(r.name).trim().toLowerCase(), r.amount, r.currency, r.frequency, r.every, r.dueDay, r.dueMonth, r.startDate, r.endDate || ''].join('|');
    // Applies the changes that were not handled before. Throws only on a database error; the transaction then undoes
    // everything (changes AND the handled-id list), so a later try starts clean.
    function applyInbox(db, changes, today, at) {
        const st = readInboxLog(db), done = new Set(st.ids), results = [];
        const rows = rowsOf(db, 'SELECT * FROM events ORDER BY id').map(evRow), byId = new Map(rows.map(r => [Number(r.id), r]));
        const skip = reason => ({ status: 'skipped', reason });
        let pay = null;                                                   // pay tables, read on first use
        const payData = () => {
            if (!pay) {
                const cs = rowsOf(db, 'SELECT * FROM commitments ORDER BY id').map(payRow);
                const logs = rowsOf(db, 'SELECT * FROM expense_logs ORDER BY id').map(l => ({ ...l, amount: toMoney(l.amount), commitmentId: toInt(l.commitmentId) ?? '' }));
                const skips = rowsOf(db, 'SELECT commitmentId, commitmentDate FROM skips');
                pay = { cs, byId: new Map(cs.map(r => [Number(r.id), r])), logs, skips };
            }
            return pay;
        };
        const reload = (t, id) => rowsOf(db, `SELECT * FROM ${t} WHERE id = ${Number(id)}`)[0];
        // Commitments: add, update (amount / due date / notes), paid, skip.
        const onePay = c => {
            const P = payData();
            if (c.op === 'add') {
                if ('rowId' in c || 'expect' in c || 'date' in c) return skip('an add has no "rowId", "date" or "expect"');
                const bad = checkTyped(c.fields, PAY_ADD); if (bad) return skip(bad);
                const r = payRow({ name: '', category: '', amount: 0, currency: 'AED', frequency: 'Monthly', every: 1, dueDay: null, dueMonth: null, startDate: '', endDate: '', method: '', notes: '', pausedMonth: '', archived: 0, ...c.fields });
                r.name = r.name.trim();
                const v = validateCommitment(r), k = Object.keys(v); if (k.length) return skip(v[k[0]]);
                if (P.cs.some(x => payKey(x) === payKey(r))) return skip('a payment like this already exists');
                r.id = P.cs.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
                db.run(INS('commitments'), dbValues('commitments', r));
                const saved = payRow(reload('commitments', r.id)); P.cs.push(saved); P.byId.set(Number(saved.id), saved);
                return { status: 'applied', rowId: saved.id, title: saved.name };
            }
            const id = toInt(c.rowId), row = id ? P.byId.get(id) : null;
            if (!row) return skip('no row with this "rowId"');
            if (!isPlainObj(c.expect) || typeof c.expect.name !== 'string') return skip('"expect" must give the row\'s current "name"');
            const said = { rowId: id, title: row.name };
            for (const [k, v] of Object.entries(c.expect)) {
                if (!PAY_EXPECT.includes(k)) return skip(`"expect" cannot check "${k}"`);
                if (!sameVal(row[k], v)) return { status: 'skipped', reason: `the row was changed in the app since Claude read it ("${k}" is different now)`, ...said };
            }
            if (isArchived(row)) return { status: 'skipped', reason: 'it is in the archive; restore it in the app first', ...said };
            const errs = validateCommitment(row); if (Object.keys(errs).length) return { status: 'skipped', reason: 'it has invalid fields; fix it in the app first', ...said };
            const paid = buildPaidIndex(P.logs), skipped = buildSkipIndex(P.skips);
            const settledDates = () => [...P.logs.filter(l => Number(l.commitmentId) === id && validISO(l.commitmentDate)).map(l => l.commitmentDate),
                ...P.skips.filter(k => Number(k.commitmentId) === id && validISO(k.commitmentDate)).map(k => k.commitmentDate)];
            if (c.op === 'update') {
                if ('date' in c) return { ...skip('an update has no "date"'), ...said };
                const bad = checkTyped(c.fields, PAY_ADD, PAY_UPDATE); if (bad) return { ...skip(bad), ...said };
                const next = { ...row, ...c.fields, dueDay: 'dueDay' in c.fields ? (c.fields.dueDay ?? '') : row.dueDay, dueMonth: 'dueMonth' in c.fields ? (c.fields.dueMonth ?? '') : row.dueMonth };
                const v = validateCommitment(next), k = Object.keys(v); if (k.length) return { ...skip(v[k[0]]), ...said };
                if (PAY_UPDATE.every(f => sameVal(next[f], row[f]))) return { status: 'skipped', reason: 'nothing to change', ...said };
                // Every date already paid or skipped must still be a due date, or that payment would lose its month.
                const lost = settledDates().filter(d => !occurrencesOf(next, d, d).length);
                if (lost.length) return { status: 'skipped', reason: `the due date ${lost[0]} is already paid or skipped and would no longer match; change it in the app`, ...said };
                db.run(UPSERT('commitments'), dbValues('commitments', next));
                const saved = payRow(reload('commitments', id)); Object.keys(row).forEach(f => delete row[f]); Object.assign(row, saved);
                return { status: 'applied', ...said, title: saved.name };
            }
            // paid / skip settle one due date
            if (c.op === 'skip' && 'fields' in c) return { ...skip('"skip" takes no "fields"'), ...said };
            let date = c.date;
            if (date === undefined && c.op === 'paid') date = payTarget(row, paid, today, skipped);
            if (typeof date !== 'string' || !validISO(date)) return { ...skip(c.op === 'skip' ? '"date" must give the due date to skip' : (date === '' ? 'nothing left to pay' : '"date" must be a date like 2027-01-31')), ...said };
            if (!occurrencesOf(row, date, date).length) return { status: 'skipped', reason: `${date} is not a due date of this payment`, ...said };
            if (paid.has(occKey(id, date))) return { status: 'skipped', reason: `${date} is already paid`, ...said, date };
            const ops = [];
            if (c.op === 'paid') {
                if ('fields' in c) { const bad = checkTyped(c.fields, PAID_FIELDS); if (bad) return { ...skip(bad), ...said }; }
                const f = c.fields || {}, actual = f.actualDate || today;
                if (actual > today) return { ...skip('"actualDate" cannot be in the future'), ...said };
                const log = { id: P.logs.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1, actualDate: actual, commitmentDate: date, commitmentId: id, category: row.category || 'General', item: row.name || 'Payment',
                    amount: toMoney(f.amount ?? row.amount), currency: row.currency || 'AED', method: f.method ?? (row.method || ''), notes: f.notes ?? ('Payment for due date ' + date) };     // same row as "Mark paid"
                const v = validateLog(log, P.cs), k = Object.keys(v); if (k.length) return { ...skip(v[k[0]]), ...said };
                db.run(INS('expense_logs'), dbValues('expense_logs', log)); P.logs.push(log);
            } else {
                if (skipped.has(occKey(id, date))) return { status: 'skipped', reason: `${date} is already marked not required`, ...said, date };
                db.run('INSERT OR REPLACE INTO skips (commitmentId, commitmentDate) VALUES (?, ?)', [id, date]); P.skips.push({ commitmentId: id, commitmentDate: date });
            }
            if (pauseActive(row, today) && monthKey(date) === row.pausedMonth) {      // settling the paused month's date resumes it, as in the app
                db.run('UPDATE commitments SET pausedMonth = ? WHERE id = ?', [null, id]); row.pausedMonth = '';
            }
            return { status: 'applied', ...said, date };
        };
        const one = c => {
            const extra = Object.keys(c).filter(k => !INBOX_KEYS.includes(k));
            if (extra.length) return skip(`unknown key "${extra[0]}"`);
            if (typeof c.table !== 'string' || !own(INBOX_OPS, c.table)) return skip('"table" must be "events" or "commitments"');
            if (!INBOX_OPS[c.table].includes(c.op)) return skip(`"op" must be ${INBOX_OPS[c.table].join(', ')}`);
            if (c.table === 'commitments') return onePay(c);
            if ('date' in c) return skip('events take no "date"');
            if (c.op === 'add') {
                if ('rowId' in c || 'expect' in c) return skip('an add has no "rowId" or "expect"');
                const bad = checkInboxFields(c.fields); if (bad) return skip(bad);
                const r = { title: '', kind: 'Task', eventDate: '', repeatUnit: 'None', repeatEvery: 1, endDate: '', doneDate: '', notes: '', priority: 0, ...c.fields };
                r.title = r.title.trim();
                const v = validateEvent(r), k = Object.keys(v); if (k.length) return skip(v[k[0]]);
                if (rows.some(x => eventKey(x) === eventKey(r))) return skip('a row like this already exists');
                r.id = rows.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
                db.run(INS('events'), dbValues('events', r));
                const saved = evRow(rowsOf(db, `SELECT * FROM events WHERE id = ${Number(r.id)}`)[0]);
                rows.push(saved); byId.set(Number(saved.id), saved);
                return { status: 'applied', rowId: saved.id, title: saved.title };
            }
            const id = toInt(c.rowId), row = id ? byId.get(id) : null;
            if (!row) return skip('no row with this "rowId"');
            if (!isPlainObj(c.expect) || typeof c.expect.title !== 'string') return skip('"expect" must give the row\'s current "title"');
            for (const [k, v] of Object.entries(c.expect)) {
                if (!own(INBOX_FIELDS, k) && k !== 'doneDate') return skip(`"expect" cannot check "${k}"`);
                if (!sameVal(row[k], v)) return { status: 'skipped', reason: `the row was changed in the app since Claude read it ("${k}" is different now)`, rowId: id, title: row.title };
            }
            let next;
            if (c.op === 'update') {
                const bad = checkInboxFields(c.fields); if (bad) return skip(bad);
                next = { ...row, ...c.fields }; next.title = String(next.title).trim();
                if (next.kind === 'Note') Object.assign(next, { eventDate: '', repeatUnit: 'None', repeatEvery: 1, endDate: '', doneDate: '' });
                if (next.repeatUnit === 'None') { next.repeatEvery = 1; next.endDate = ''; }
                const v = validateEvent(next), k = Object.keys(v); if (k.length) return { ...skip(v[k[0]]), rowId: id, title: row.title };
                if (Object.keys(next).every(f => sameVal(next[f], row[f]))) return { status: 'skipped', reason: 'nothing to change', rowId: id, title: row.title };
            } else {
                if ('fields' in c) return skip('done / undone take no "fields"');
                if (row.kind !== 'Task') return { status: 'skipped', reason: 'only a task can be ticked', rowId: id, title: row.title };
                const isDone = eventDone(row, today);
                if (c.op === 'done' && isDone) return { status: 'skipped', reason: 'already done', rowId: id, title: row.title };
                if (c.op === 'undone' && !isDone) return { status: 'skipped', reason: 'not done', rowId: id, title: row.title };
                next = { ...row, doneDate: c.op === 'done' ? (eventDates(row, today).cur || today) : '' };      // same as ticking it in the app
            }
            db.run(UPSERT('events'), dbValues('events', next));
            const saved = evRow(rowsOf(db, `SELECT * FROM events WHERE id = ${id}`)[0]);
            Object.keys(row).forEach(k => delete row[k]); Object.assign(row, saved);
            return { status: 'applied', rowId: id, title: saved.title };
        };
        return inTx(db, () => {
            for (const c of changes) {
                if (done.has(c.id)) continue;
                const r = { id: c.id, op: String(c.op ?? '').slice(0, 10), ...one(c), at };
                if (r.title !== undefined) r.title = String(r.title).slice(0, 200);
                results.push(r); done.add(c.id);
            }
            if (results.length) {
                const ids = [...st.ids, ...results.map(r => r.id)].slice(-INBOX.maxIds), log = [...st.log, ...results].slice(-INBOX.maxLog);
                writeSetting(db, 'claudeInbox', JSON.stringify({ ids, log }));
                if (results.some(r => r.status === 'applied')) writeSetting(db, 'exportPending', '1');
            }
            return { results, applied: results.filter(r => r.status === 'applied').length };
        });
    }

    /* ------------------------------------------------------------------ validation (returns {field: message}) */
    const money = v => !(v === '' || v === null || v === undefined) && Number.isFinite(Number(v));
    const needsDueMonth = o => o.frequency === 'Yearly' || (o.frequency === 'Monthly' && toInt(o.every) > 1);
    function validateCommitment(o) {
        const e = {};
        if (!String(o.name || '').trim()) e.name = 'Name is required'; else if (String(o.name).length > 100) e.name = 'Name is too long (max 100)';
        if (!money(o.amount) || Number(o.amount) <= 0) e.amount = 'Amount must be a number above 0'; else if (Number(o.amount) > 1e12) e.amount = 'Amount is too large';
        if (!ENUMS.frequency.includes(o.frequency)) e.frequency = 'Choose a frequency';
        if (!validISO(o.startDate)) e.startDate = 'Select a valid start date';
        const hasEnd = !(o.endDate === '' || o.endDate === null || o.endDate === undefined);
        if (hasEnd && !validISO(o.endDate)) e.endDate = 'Select a valid end date';
        else if (hasEnd && validISO(o.startDate) && o.endDate < o.startDate) e.endDate = 'End date must be on/after the start date';
        const day = toInt(o.dueDay), mon = toInt(o.dueMonth), every = toInt(o.every ?? 1);
        if (o.frequency === 'One-Time') { if (!hasEnd) e.endDate = e.endDate || 'Due date is required'; }
        else {
            if (every === null || every < 1 || every > MAX_EVERY) e.every = `Repeat interval must be 1-${MAX_EVERY}`;
            if (day === null || day < 1 || day > 31) e.dueDay = 'Select a due day (1-31)';
            if (needsDueMonth(o)) {                              // yearly, or every N months: the month it is first due
                if (mon === null || mon < 1 || mon > 12) e.dueMonth = 'Select a month';
                else if (o.frequency === 'Yearly' && day !== null && day > daysInMonth(2024, mon)) e.dueDay = 'This month has fewer days';
            }
        }
        if (!e.endDate && !e.startDate && !e.dueDay && !e.dueMonth && o.frequency !== 'One-Time' && validISO(o.startDate) && hasEnd && !occurrencesOf(o, o.startDate, o.endDate).length) e.endDate = 'No due date falls between start and end';
        return e;
    }
    function validateLog(o, commitments = []) {
        const e = {};
        if (!validISO(o.actualDate)) e.actualDate = 'Select a valid actual date';
        const hasCd = !(o.commitmentDate === '' || o.commitmentDate === null || o.commitmentDate === undefined);
        if (hasCd && !validISO(o.commitmentDate)) e.commitmentDate = 'Select a valid commitment date';
        const cid = toInt(o.commitmentId);
        if (cid) {
            const c = commitments.find(x => Number(x.id) === cid);
            if (!c) e.commitmentId = 'Linked commitment no longer exists';
            else if (!hasCd) e.commitmentDate = 'Commitment date is required when linked';
            else if (!e.commitmentDate && !occurrencesOf(c, o.commitmentDate, o.commitmentDate).length) e.commitmentDate = 'Not a due date of the linked commitment';
        } else if (hasCd && !e.commitmentDate) { /* planned date without a link is allowed */ }
        if (!String(o.item || '').trim()) e.item = 'Description is required';
        if (!money(o.amount) || Number(o.amount) <= 0) e.amount = 'Amount must be a number above 0';
        return e;
    }
    function validateEvent(o) {
        const e = {};
        if (!String(o.title || '').trim()) e.title = 'Title is required'; else if (String(o.title).length > 200) e.title = 'Title is too long (max 200)';
        if (!ENUMS.kind.includes(o.kind)) e.kind = 'Choose Event, Task or Note';
        if (o.kind === 'Note') return e;                                       // a note is just a title and text
        if (!validISO(o.eventDate)) e.eventDate = 'Select a valid date';
        if (!ENUMS.repeatUnit.includes(o.repeatUnit)) e.repeatUnit = 'Choose how it repeats';
        else if (o.repeatUnit !== 'None') {
            const n = toInt(o.repeatEvery ?? 1); if (n === null || n < 1 || n > MAX_EVERY) e.repeatEvery = `Repeat interval must be 1-${MAX_EVERY}`;
            const hasEnd = !(o.endDate === '' || o.endDate === null || o.endDate === undefined);
            if (hasEnd && !validISO(o.endDate)) e.endDate = 'Select a valid end date';
            else if (hasEnd && validISO(o.eventDate) && o.endDate < o.eventDate) e.endDate = 'End date must be on/after the date';
        }
        return e;
    }

    root.Core = {
        SCHEMA_VERSION, SCHEMA, ENUMS, DEFAULTS, MAX_EVERY, MONTH_NAMES, SORT_COLS, SETTINGS, BREAKDOWN_MODES,
        toInt, toMoney, addTo, pad2, isLeap, daysInMonth, iso, isISO, isMonthKey, ymd, validISO, todayISO, monthKey, monthStart, monthEnd, clampDay, addMonths, addDays, daysBetween, fmtDate,
        occurrencesOf, everyOf, frequencyLabel, needsDueMonth, PRIORITIES, priorityOf, eventDates, eventDone, eventClosed, eventOccurrence, repeatLabel, seriesEnd, parseCSV, parseDate, eventsFromCSV, EVENT_CSV_COLUMNS, occKey, buildPaidIndex, buildSkipIndex, pauseActive, isArchived, statusOf, payTarget, makeWindow, previousWindow, shiftSelection, sanitizeSelection, analyze, trend, breakdownMode, moneyBreakdown, nextEventDate, eventState,
        buildLogQuery, queryAll, rowsOf, listTables, getVersion, createSchema, INS, UPSERT, dbValues, inTx, ensureSchema, readSettings, writeSetting,
        validateCommitment, validateLog, validateEvent, INBOX, parseInbox, readInboxLog, mergeInboxLog, applyInbox
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.Core;
})(typeof window !== 'undefined' ? window : globalThis);
