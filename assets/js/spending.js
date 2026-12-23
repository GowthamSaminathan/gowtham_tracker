/* spending.js - the "My spending" screen (one full year of bank and card statements). Logic: spending-core.js.
 * Plain DOM code instead of Alpine: a year has thousands of lines, and Alpine would watch every one of them.
 * All text from the data is written with textContent, never as HTML. The app gives access through `ctx` (see mount). */
(function () {
    'use strict';
    const S = window.SpendCore, PAGE = 100;
    const TABS = [['overview', 'Overview'], ['lines', 'All lines'], ['balance', 'Balances'], ['repeat', 'Repeating & fees'], ['transfers', 'Own transfers'], ['people', 'Family & friends'], ['plan', 'Plan'], ['questions', 'Questions'], ['compare', 'Years'], ['prompt', 'AI prompt']];
    // Fixed colour for each big category, so a filter never changes the colour of what stays. Checked for colour-blind readers.
    const COLORS = { light: ['#2a78d6', '#1baf7a', '#eda100', '#008300', '#4a3aa7', '#e34948', '#e87ba4'], dark: ['#3987e5', '#199e70', '#c98500', '#008300', '#9085e9', '#e66767', '#d55181'] }, REST = { light: '#a8b0bd', dark: '#64748b' };
    let ctx = null, root = null, D = null, YEARS = [], charts = [], timer = null, view = null;
    const st = { year: null, tab: 'overview', f: null, sort: 'date', dir: -1, limit: PAGE, edit: null, tally: '', promptYear: null, unsaved: false };

    /* ---------- small DOM helpers ---------- */
    const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; kids.flat().forEach(k => { if (k !== null && k !== undefined && k !== false) e.append(k); }); return e; };
    const show = (e, yes) => e.classList.toggle('hidden', !yes);
    const on = (e, ev, fn) => { e.addEventListener(ev, fn); return e; };
    const attr = (e, o) => { Object.entries(o).forEach(([k, v]) => { if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v); }); return e; };
    const icon = n => attr(el('i', 'fa-solid ' + n), { 'aria-hidden': 'true' });
    const btn = (cls, label, fn, ic, more) => { const b = attr(el('button', 'btn ' + cls, ic && icon(ic), label), Object.assign({ type: 'button' }, more)); return on(b, 'click', fn); };
    const card = (title, sub, ...kids) => el('section', 'card p-3 sm:p-4 space-y-3 min-w-0', (title || sub) && el('div', '', title && el('h3', 'text-sm font-bold text-white', title), sub && el('p', 'text-xs text-slate-400 mt-0.5', sub)), ...kids);
    const select = (opts, value, fn, label) => { const s = attr(el('select', 'inp'), { 'aria-label': label }); opts.forEach(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; const x = document.createElement('option'); x.value = v; x.textContent = t; s.append(x); }); s.value = value; return on(s, 'change', () => fn(s.value)); };
    const field = (label, input) => el('label', 'block min-w-0', el('span', 'lbl', label), input);

    /* ---------- numbers and dates (the privacy mask of the app is used everywhere) ---------- */
    const priv = () => ctx.privacy();
    const n0 = v => priv() ? '••••' : (v < 0 ? '−' : '') + Math.abs(Math.round(v)).toLocaleString('en-US');
    const n2 = v => priv() ? '••••' : (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const m0 = (v, c) => (c || unitName()) + ' ' + n0(v);
    const nm = v => ctx.nm(v), secret = v => priv() ? '••••' : String(v ?? '');
    const unitName = () => (st.f && st.f.unit) || D.base;
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mon = m => MON[+m.slice(5, 7) - 1] + (D && m.startsWith(String(D.year)) ? '' : ' ' + m.slice(2, 4)), day = s => s ? `${+s.slice(8, 10)} ${MON[+s.slice(5, 7) - 1]} ${s.slice(0, 4)}` : '';
    const isLight = () => document.documentElement.getAttribute('data-theme') === 'light';

    // cols: [title, fn(row) -> text | Node, 'n' (number) | 'w' (wide text) | '' ]
    function table(cols, rows, opt = {}) {
        const cls = k => (k === 'n' ? ' text-right tabular-nums whitespace-nowrap' : k === 'w' ? ' min-w-[14rem] break-words' : k === 'd' ? ' whitespace-nowrap' : '');
        const t = el('table', 'w-full text-xs text-slate-200'), hr = el('tr', '');
        cols.forEach(c => { const h = attr(el('th', 'th' + (c[2] === 'n' ? ' !text-right' : '')), { scope: 'col' }); if (c[3]) { const cur = st.sort === c[3]; h.append(on(attr(el('button', 'uppercase tracking-wider hover:text-white', c[0] + (cur ? (st.dir > 0 ? ' ↑' : ' ↓') : '')), { type: 'button' }), 'click', () => { st.dir = cur ? -st.dir : (['date', 'moneyOut', 'moneyIn', 'baseAmount'].includes(c[3]) ? -1 : 1); st.sort = c[3]; draw(); })); if (cur) h.setAttribute('aria-sort', st.dir > 0 ? 'ascending' : 'descending'); } else h.append(c[0]); hr.append(h); });
        t.append(el('thead', '', hr)); const b = el('tbody', 'divide-y divide-slate-800');
        rows.forEach(r => { const tr = el('tr', opt.row ? opt.row(r) : ''); cols.forEach(c => tr.append(el('td', 'px-2 py-1.5 align-top' + cls(c[2]), c[1](r) ?? ''))); b.append(tr); });
        if (!rows.length) { const td = el('td', 'px-2 py-6 text-center text-slate-400', opt.empty || 'Nothing here.'); td.colSpan = cols.length; b.append(el('tr', '', td)); }
        t.append(b); if (opt.foot) t.append(el('tfoot', 'border-t border-slate-600 font-bold text-white', el('tr', '', opt.foot.map((v, i) => el('td', 'px-2 py-1.5' + cls(cols[i][2]), v)))));
        return attr(el('div', 'overflow-x-auto -mx-1 px-1', t), { tabindex: '0', role: 'region', 'aria-label': opt.label || 'Table' });
    }
    const kpi = (label, value, sub) => el('div', 'kpi !p-3', el('p', 'kpi-l', label), el('p', 'kpi-v !text-lg text-white', value), sub && el('p', 'text-[11px] text-slate-400 mt-0.5', sub));
    const badge = (text, good) => el('span', 'badge ' + (good ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'), text);

    /* ---------- data ---------- */
    function refresh(year) {
        const db = ctx && ctx.db(); if (!db) return;
        YEARS = S.listYears(db); const has = y => YEARS.some(x => x.year === y);
        const y = has(year) ? year : has(st.year) ? st.year : (YEARS[0] || {}).year || null;
        if (y !== st.year) { st.f = null; st.limit = PAGE; st.edit = null; st.tally = ''; }
        st.year = y; D = y ? S.readYear(db, y) : null; if (D && !st.f) st.f = S.BLANK(y);
    }
    const saved = () => { const ok = ctx.save(); st.unsaved = !ok; if (!ok) ctx.toast('This change is not saved. The browser storage is full or blocked.', 'error'); return ok; };
    const prevYear = () => { const db = ctx.db(); return YEARS.some(y => y.year === D.year - 1) ? S.readYear(db, D.year - 1) : null; };

    async function loadFile(input) {
        const file = input.files && input.files[0]; if (!file) return;
        try {
            const p = S.parseFile(await file.text()); if (p.errors.length) { problem('This file was not loaded', p.errors); return; }
            const y = p.data.year; if (YEARS.some(x => x.year === y) && !confirm(`${y} is already here. Replace it with this file?\n\nYour own changes for ${y} (categories, answers and plan numbers) are kept.`)) return;
            if (store(p.data)) { st.tab = 'overview'; refresh(y); draw(); ctx.toast(`${y} loaded: ${p.data.lines.length} lines.`); }
        } catch (e) { console.error(e); problem('This file was not loaded', [e.message || String(e)]); } finally { input.value = ''; }
    }
    // Saves a checked year. If the browser has no room for it, the database goes back to how it was.
    function store(data, quiet) {
        const db = ctx.db(), old = S.readYear(db, data.year), back = old && S.checkFile(S.exportYear(old)).data;
        S.saveYear(db, data, new Date().toISOString()); try { db.run('VACUUM'); } catch (e) { }
        if (ctx.save()) return true;
        S.inTx(db, () => S.dropYear(db, data.year, !old)); if (back) S.saveYear(db, back, old.loadedAt); try { db.run('VACUUM'); } catch (e) { } ctx.save();
        if (!quiet) problem('Not enough space', ['The browser storage is full, so this year was not saved. Your other data did not change. Export and remove an old year, then try again.']); return false;
    }
    let message = null; const problem = (title, list) => { message = { title, list }; draw(); if (root) root.scrollIntoView({ block: 'start' }); };
    function save(blob, name) { const u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 1500); }

    /* ---------- screen ---------- */
    function draw() {
        if (!root || !ctx) return; charts.forEach(c => { try { c.destroy(); } catch (e) { } }); charts = [];
        const top = el('div', 'card p-3 sm:p-4 space-y-3'), head = el('div', 'flex flex-wrap items-center gap-2');
        head.append(el('h2', 'text-sm font-bold text-white mr-auto', icon('fa-wallet'), ' My spending'));
        if (D) { const s = select(YEARS.map(y => [y.year, String(y.year)]), st.year, v => { refresh(+v); draw(); }, 'Year'); s.id = 'spendYear'; s.classList.add('!w-24', 'font-bold'); head.append(s); }
        const inp = attr(el('input', 'sr-only'), { type: 'file', accept: '.json,application/json', name: 'load-spending-file' }); on(inp, 'change', () => loadFile(inp));
        head.append(attr(el('label', 'btn btn-sky cursor-pointer focus-within:ring-2 focus-within:ring-sky-400', icon('fa-file-import'), 'Load file', inp), { title: 'Load a yearly spending file (.json)' }));
        if (D) head.append(btn('btn-ghost', 'Export', () => save(new Blob([JSON.stringify(S.exportYear(D))], { type: 'application/json' }), `claude_spending_${D.year}.json`), 'fa-download', { title: 'Save this year as a file, with your changes' }), btn('btn-red', '', removeYear, 'fa-trash-can', { title: 'Remove this year', 'aria-label': 'Remove this year' }));
        top.append(head);
        if (D) top.append(el('p', 'text-xs text-slate-400', D.info.covers && D.info.covers.from ? `${day(D.info.covers.from)} to ${day(D.info.covers.to)}. ` : '', D.info.covers && D.info.covers.note ? D.info.covers.note + ' ' : '', Object.entries(D.info.rates || {}).map(([c, r]) => `1 ${D.base} = ${r} ${c}. `).join('')));
        const parts = [top];
        if (message) { const m = message; parts.push(attr(el('div', 'bg-red-950/40 border border-red-800/60 rounded-2xl p-3 text-xs text-red-300 space-y-1', el('div', 'flex items-center gap-2', el('b', '', m.title), btn('btn-ghost ml-auto !py-1', 'Close', () => { message = null; draw(); })), el('ul', 'list-disc pl-4 space-y-0.5', m.list.map(x => el('li', '', x)))), { role: 'alert' })); }
        if (!D && st.tab !== 'prompt') {
            parts.push(card('No yearly data yet', 'Here you see one full year of your bank and card statements: where the money went, balances, repeating payments and a plan for the next year.', el('ol', 'list-decimal pl-5 text-xs text-slate-300 space-y-1', el('li', '', 'Copy the AI prompt and give it to Claude together with your statements.'), el('li', '', 'You get one file for the year.'), el('li', '', 'Press “Load file” and choose it.')), btn('btn-em', 'Show the AI prompt', () => { st.tab = 'prompt'; draw(); }, 'fa-wand-magic-sparkles')));
        } else {
            const tabs = attr(el('div', 'seg !flex-nowrap overflow-x-auto max-w-full'), { role: 'group', 'aria-label': 'Parts of My spending' });
            TABS.filter(t => D ? (t[0] !== 'compare' || YEARS.length > 1) : t[0] === 'prompt').forEach(([id, name]) => { const b = on(attr(el('button', 'whitespace-nowrap shrink-0', id === 'plan' ? `Plan ${D.year + 1}` : name), { type: 'button', 'aria-pressed': st.tab === id ? 'true' : 'false', 'data-sp': id }), 'click', () => { st.tab = id; st.edit = null; draw(); }); tabs.append(b); });
            parts.push(tabs); if (st.tab === 'compare' && YEARS.length < 2) st.tab = 'overview';
            if (D && (st.tab === 'overview' || st.tab === 'lines')) parts.push(filters());
            view = el('div', 'space-y-3 min-w-0'); parts.push(view);
        }
        root.replaceChildren(...parts); if (view && view.isConnected) body();
        const sel = tabsActive(); if (sel && sel.parentElement.scrollWidth > sel.parentElement.clientWidth) sel.parentElement.scrollLeft = sel.offsetLeft - 60;
    }
    const tabsActive = () => root.querySelector('.seg [aria-pressed="true"]');
    function body() { if (!view) return; charts.forEach(c => { try { c.destroy(); } catch (e) { } }); charts = []; view.replaceChildren(); ({ overview, lines, balance, repeat, transfers, people, plan, questions, compare, prompt: promptTab })[st.tab](view); }
    function removeYear() {
        if (!confirm(`Remove all spending data of ${D.year} from this tracker?\n\nThis includes your changes for ${D.year}. Press Export first if you want to keep a file. Your payments, expense log and events are not touched.`)) return;
        const db = ctx.db(), y = D.year; S.inTx(db, () => S.dropYear(db, y, true)); try { db.run('VACUUM'); } catch (e) { } saved(); st.year = null; refresh(); draw(); ctx.toast(`${y} removed.`);
    }

    /* ---------- filters ---------- */
    let openF = false;
    function filters() {
        const f = st.f, uniq = k => [...new Set(D.lines.map(t => t[k]))].filter(Boolean).sort((a, b) => a.localeCompare(b)), set = (k, v, late) => { f[k] = v; st.limit = PAGE; st.edit = null; clearTimeout(timer); if (late) timer = setTimeout(() => { body(); mark(); }, 250); else { body(); mark(); } };
        const inp = (k, type, more) => { const i = attr(el('input', 'inp'), Object.assign({ type, 'data-f': k }, more)); i.value = f[k]; return on(i, type === 'date' ? 'change' : 'input', () => set(k, i.value, type !== 'date')); };
        const pick = (k, all, opts) => { const s = select([['', all], ...(opts || uniq(k).map(x => [x, ['merchant', 'account'].includes(k) ? nm(x) : x]))], f[k], v => set(k, v), all); s.dataset.f = k; return s; };
        const cur = uniq('currency').filter(c => c !== D.base), box = el('div', 'card p-3 space-y-2'), row = el('div', 'flex items-center gap-2');
        const more = btn('btn-ghost', 'Filters', () => { openF = !openF; show(grid, openF); more.setAttribute('aria-expanded', openF); }, 'fa-filter', { 'aria-expanded': openF ? 'true' : 'false' }), count = el('span', 'badge bg-sky-600 text-onaccent'), clear = btn('btn-ghost', 'Clear', () => { st.f = S.BLANK(D.year); st.limit = PAGE; draw(); }, 'fa-xmark');
        const mark = () => { const b = S.BLANK(D.year), n = Object.keys(b).filter(k => String(f[k]) !== String(b[k])).length; count.textContent = n; show(count, n); show(clear, n); }; filters.mark = mark;
        row.append(el('div', 'flex-1 min-w-0', inp('q', 'search', { placeholder: 'Search shop, person, text or amount', 'aria-label': 'Search', autocomplete: 'off' })), more, count, clear);
        const grid = el('div', 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2', field('From', inp('from', 'date')), field('To', inp('to', 'date')), field('Whose account', pick('person', 'Everyone')), field('Account', pick('account', 'All accounts')), field('Category', pick('category', 'All categories')), field('Shop or person', pick('merchant', 'All')),
            field('Kind', pick('type', 'All kinds')), field('In or out', pick('dir', 'Both', [['out', 'Money out'], ['in', 'Money in']])), field('Amount from', inp('min', 'number', { min: 0, step: 'any', placeholder: '0' })), field('Amount to', inp('max', 'number', { min: 0, step: 'any', placeholder: 'No limit' })), cur.length ? field('Show totals in', pick('unit', `${D.base} (all changed to ${D.base})`, [D.base, ...cur].map(c => [c, `Only ${c} accounts`]))) : null);
        show(grid, openF); box.append(row, grid); mark(); return box;
    }
    const goTo = (patch, tab) => { Object.assign(st.f, patch); st.limit = PAGE; if (tab) st.tab = tab; draw(); };
    const mainCats = () => S.spendingBy(D.lines.filter(t => t.date.startsWith(D.year + '-')), 'category').slice(0, 7).map(c => c.key);

    /* ---------- overview ---------- */
    function overview(v) {
        const L = S.filterLines(D, st.f), u = st.f.unit, T = S.totals(L, u), cats = S.spendingBy(L, 'category', u), months = S.monthsOf(L);
        v.append(el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-2', kpi('Spending', m0(T.spending), 'After refunds'), kpi('Money in', m0(T.moneyIn), 'Salaries, refunds from insurance or tax, interest'), kpi('Family and friends', m0(T.people), 'Sent minus received. Not in spending'), kpi('Not clear yet', m0(T.notClear), 'Inside spending. See Questions')));
        if (!L.length) { v.append(card('Nothing found', 'No lines with these filters.')); return; }
        const M = mainCats(), light = isLight() ? 'light' : 'dark', color = c => M.includes(c) ? COLORS[light][M.indexOf(c)] : REST[light];
        const keys = [...M.filter(c => cats.some(x => x.key === c)), 'All other'], sum = (k, m) => S.r2(cats.filter(c => k === 'All other' ? !M.includes(c.key) : c.key === k).reduce((s, c) => s + (c.months[m] || 0), 0));
        v.append(card('Spending each month', 'The numbers are in the table below.', chart('bar', months.map(mon), keys.map(k => ({ label: k, data: months.map(m => sum(k, m)), backgroundColor: color(k), stack: 's', borderWidth: 1, borderColor: isLight() ? '#fff' : '#0f172a' })), true)));
        const bars = (rows, total, pick) => el('div', 'space-y-1', rows.map(r => { const max = Math.max(1, ...rows.map(x => x.total)), b = on(attr(el('button', 'w-full grid grid-cols-[minmax(6rem,34%)_1fr_auto] items-center gap-2 text-left text-xs hover:bg-slate-800 rounded-lg px-1.5 py-1'), { type: 'button', title: 'Show only this' }), 'click', () => pick(r.key)), fill = el('span', 'block h-2.5 rounded-r'); fill.style.width = Math.max(0, r.total / max * 100) + '%'; fill.style.backgroundColor = COLORS[light][0]; b.append(el('span', 'text-slate-200 break-words', nm(r.key)), el('span', '', fill), el('span', 'tabular-nums text-slate-200', n0(r.total), el('span', 'text-slate-400', total ? `  ${(r.total / total * 100).toFixed(1)}%` : `  ${r.times}×`))); return b; }));
        const catBars = bars(cats, T.spending, k => goTo({ category: st.f.category === k ? '' : k }));
        v.append(el('div', 'grid lg:grid-cols-2 gap-3 items-start', card('By category', 'Press a line to filter.', catBars), card('Top shops and people', 'Without loans and bank fees. Press a line to filter.', bars(S.spendingBy(L.filter(t => !['Loans', 'Bank fees'].includes(t.category)), 'merchant', u).filter(x => x.total > 0).slice(0, 20), 0, k => goTo({ merchant: st.f.merchant === k ? '' : k })))));
        const io = S.inAndOut(L, u);
        v.append(card('Money in and spending each month', 'By the dates in the statements.', chart('bar', io.map(m => mon(m.month)), [{ label: 'Money in', data: io.map(m => m.moneyIn), backgroundColor: '#1baf7a', borderRadius: 4 }, { label: 'Spending', data: io.map(m => m.spending), backgroundColor: '#d95926', borderRadius: 4 }])));
        const pivot = (title, sub, rows, first) => card(title, sub, table([[first, r => nm(r.key), 'd'], ...months.map(m => [mon(m), r => r.months[m] ? n0(r.months[m]) : '', 'n']), ['Total', r => n0(r.total), 'n']], rows, { label: title, foot: ['All', ...months.map(m => n0(rows.reduce((s, r) => s + (r.months[m] || 0), 0))), n0(rows.reduce((s, r) => s + r.total, 0))] }));
        const med = cats.filter(c => /^Medical|clinic|hospital/i.test(c.key)); if (med.length > 1) v.append(pivot('Medical costs', '', med, 'Where'));
        v.append(pivot('Each month by category', 'Minus means more refunds than spending.', cats, 'Category'), pivot('Each month by person', 'Whose account paid.', S.spendingBy(L, 'person', u), 'Person'), pivot('Each month by account', 'Paying a card bill is not spending. The things bought with the card are.', S.spendingBy(L, 'account', u), 'Account'));
        if (D.docs.notices.length) v.append(card('Things to look at', `For the whole of ${D.year}. The filters do not change this list.`, el('ul', 'space-y-2 text-xs', D.docs.notices.map(n => el('li', '', el('b', 'block text-slate-100', priv() ? 'Hidden while amounts are masked' : n.title), el('span', 'text-slate-400', secret(n.text)))))));
    }
    function chart(type, labels, datasets, stacked) {
        const c = el('canvas'), box = el('div', 'relative h-64', c); if (typeof Chart === 'undefined') return box;
        const grid = isLight() ? 'rgba(203,213,225,.8)' : 'rgba(51,65,85,.55)', ink = isLight() ? '#475569' : '#94a3b8', u = unitName();
        requestAnimationFrame(() => { if (!c.isConnected) return; charts.push(new Chart(c, { type, data: { labels, datasets: datasets.map(d => Object.assign({ maxBarThickness: 48 }, d)) }, options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
            plugins: { legend: { labels: { boxWidth: 10, color: ink, font: { size: 11 } } }, tooltip: { filter: x => x.parsed.y !== 0, callbacks: { label: x => `${x.dataset.label}: ${u} ${n0(x.parsed.y)}`, footer: x => stacked ? `Total: ${u} ${n0(x.reduce((s, i) => s + i.parsed.y, 0))}` : '' } } },
            scales: { x: { stacked: !!stacked, grid: { display: false }, ticks: { color: ink } }, y: { stacked: !!stacked, grid: { color: grid }, ticks: { color: ink, callback: x => priv() ? '•••' : Math.abs(x) >= 1000 ? x / 1000 + 'K' : x } } } } })); });
        attr(c, { role: 'img', 'aria-label': 'Chart. The numbers are in the tables below.' }); return box;
    }

    /* ---------- all lines ---------- */
    const catList = () => [...new Set([...S.CATEGORIES, ...D.lines.filter(t => t.type === 'Spending').map(t => t.category)])].sort((a, b) => a.localeCompare(b));
    const choices = () => [...catList(), ...Object.keys(S.SPECIAL)];
    function lines(v) {
        const L = S.filterLines(D, st.f), T = S.totals(L, st.f.unit), k = st.sort, val = t => k === 'moneyOut' ? (t.moneyOut ? t.baseAmount : 0) : k === 'moneyIn' ? (t.moneyIn ? -t.baseAmount : 0) : t[k];
        const A = [...L].sort((a, b) => { const p = val(a), q = val(b); return (typeof p === 'number' ? p - q : String(p).localeCompare(String(q))) * st.dir || (a.date < b.date ? 1 : a.date > b.date ? -1 : a.n - b.n); });
        const cat = t => {
            if (st.edit !== t.n) return on(attr(el('button', 'text-left underline decoration-dotted underline-offset-2 hover:text-sky-300', t.category), { type: 'button', title: 'Change the category', 'data-line': t.n }), 'click', () => { st.edit = t.n; body(); const s = view.querySelector('[data-edit]'); if (s) s.focus(); });
            const same = D.lines.filter(x => x.merchant === t.merchant && x.type === t.type), s = select([['', 'Choose…'], ...choices()], choices().includes(t.category) ? t.category : '', () => { }, 'New category'); s.dataset.edit = '1';
            const go = rows => { if (!s.value) return; S.setCategory(ctx.db(), D.year, rows, s.value); saved(); st.edit = null; refresh(); body(); ctx.toast(`${rows.length} line${rows.length > 1 ? 's' : ''} changed.`); };
            return el('div', 'space-y-1 min-w-[11rem]', s, el('div', 'flex flex-wrap gap-1', btn('btn-em !px-2 !py-1', 'This line', () => go([t])), same.length > 1 && btn('btn-sky !px-2 !py-1', `All ${same.length} of this shop`, () => go(same)), btn('btn-ghost !px-2 !py-1', 'Cancel', () => { st.edit = null; body(); })));
        };
        const box = card('All lines', `${L.length.toLocaleString('en-US')} lines. Money out ${m0(T.out)}, money in ${m0(T.in)}. Press a category to change it.`,
            table([['Date', t => day(t.date), 'd', 'date'], ['Account', t => t.account, '', 'account'], ['Shop or person', t => nm(t.merchant), '', 'merchant'], ['Category', cat, '', 'category'], ['Kind', t => t.type, '', 'type'], ['Out', t => t.moneyOut ? n2(t.moneyOut) : '', 'n', 'moneyOut'], ['In', t => t.moneyIn ? n2(t.moneyIn) : '', 'n', 'moneyIn'], ['Cur.', t => t.currency, ''], ['In ' + D.base, t => n2(t.baseAmount), 'n', 'baseAmount'], ['Text in the statement', t => secret(t.details), 'w'], ['File', t => t.source, '']], A.slice(0, st.limit), { label: 'All lines', empty: 'No lines with these filters.' }));
        if (A.length > st.limit) box.append(btn('btn-ghost', `Show 200 more (${(A.length - st.limit).toLocaleString('en-US')} left)`, () => { st.limit += 200; body(); }));
        v.append(box);
    }

    /* ---------- balances ---------- */
    function balance(v) {
        const b = S.balances(D), M = S.monthly(D), C = S.checks(D, prevYear());
        v.append(card('Checks', 'The app checks this again every time.', el('ul', 'space-y-1.5 text-xs', C.map(c => el('li', 'flex gap-2', el('span', c.ok ? 'text-emerald-400' : 'text-amber-300', c.ok ? '✓' : '!'), el('span', 'min-w-0', el('b', 'text-slate-100', c.title), el('span', 'block text-slate-400', secret(c.text))))))));
        if (M.length) v.append(card(`Bank money, month by month (${D.base})`, `The year starts with what was left from December ${D.year - 1}. Every month goes on with what was left before. “Other moves” is card shopping that was not paid yet, card bills, savings, family and loans.`, el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-2', kpi(`Left from December ${D.year - 1}`, m0(b.bankStart, D.base)), kpi('In the bank at the end', m0(b.bankEnd, D.base)), kpi('Card bills open at the start', m0(b.cardStart, D.base)), kpi('Card bills open at the end', m0(b.cardEnd, D.base))),
            table([['Month', m => mon(m.month), 'd'], ['Start', m => n0(m.start), 'n'], ['Money in', m => n0(m.moneyIn), 'n'], ['Spending', m => n0(-m.spending), 'n'], ['Other moves', m => n0(m.other), 'n'], ['Left at the end', m => el('b', '', n0(m.end)), 'n']], M, { label: 'Bank money by month' })));
        if (D.docs.flow.length) v.append(card(`Where all the money went (${D.base})`, 'First the money you had and got. The minus lines are where it went. The last line is what is left.', table([['What', r => r.item, ''], ['Amount', r => n0(r.amount), 'n'], ['Note', r => secret(r.note), 'w']], D.docs.flow)));
        const rows = b.accounts.filter(a => !st.tally || a.account === st.tally).flatMap(a => a.rows.map(r => Object.assign({ cur: a.currency }, r))), calc = r => S.r2(r.opening + (r.kind === 'card' ? r.out - r.in : r.in - r.out));
        v.append(card('Account tally', 'Bank: opening + in − out = closing. Card (money you owe): opening + spent − paid = closing.', el('div', 'max-w-xs', select([['', 'All accounts'], ...b.accounts.map(a => a.account)], st.tally, x => { st.tally = x; body(); }, 'Account')),
            table([['Account', r => r.account, 'd'], ['Month or bill', r => r.period || r.month, 'd'], ['Cur.', r => r.cur, ''], ['Opening', r => n2(r.opening), 'n'], ['In', r => n2(r.in), 'n'], ['Out', r => n2(r.out), 'n'], ['Sum', r => n2(calc(r)), 'n'], ['Statement', r => n2(r.closing), 'n'], ['Result', r => Math.abs(calc(r) - r.closing) < 0.011 ? badge('Matches', true) : badge('Does not match'), ''], ['Note', r => r.note || '', '']], rows)));
        if (D.docs.files.length) v.append(card('Files that were read, and what is missing', '', table([['Folder', f => f.folder, ''], ['File', f => f.file, ''], ['Covers', f => f.covers, ''], ['Lines', f => String(f.lines ?? ''), 'n'], ['Status', f => badge(f.status || '', f.status === 'Read'), ''], ['Note', f => f.note || '', 'w']], [...D.docs.files].sort((a, b) => (a.status === 'Read') - (b.status === 'Read')))));
        if (D.docs.changes.length) v.append(card('Answers and corrections', 'What was decided while making this file.', table([['About', c => nm(c.about), ''], ['What was done', c => secret(c.done), 'w']], D.docs.changes)));
    }
    function repeat(v) {
        const R = D.docs.repeating, F = S.feesOf(D), sum = S.r2(F.reduce((s, f) => s + (f.currency === D.base ? f.amount : f.amount / (D.info.rates[f.currency] || 1)), 0));
        v.append(card('Repeating payments', '“Not seen lately” means it stopped, or it is paid another way now.', table([['Who', r => r.person || '', ''], ['Kind', r => r.kind || '', ''], ['Name', r => nm(r.name), ''], ['How often', r => r.howOften || '', ''], ['Amount', r => secret(r.amount), 'n'], ['Cur.', r => r.currency, ''], ['Times', r => String(r.times ?? ''), 'n'], ['Total', r => n2(r.total || 0), 'n'], ['In ' + D.base, r => n0(r.totalBase || 0), 'n'], ['Last paid', r => day(r.lastPaid), 'd'], ['Status', r => badge(r.status || '', r.status === 'Active'), ''], ['Paid from', r => r.accounts || '', ''], ['Note', r => secret(r.note), 'w']], R)),
            card('Bank fees, and why', `All together: ${D.base} ${n2(sum)}.`, table([['Date', f => day(f.date), 'd'], ['Account', f => f.account, ''], ['Fee', f => nm(f.fee), ''], ['Amount', f => n2(f.amount), 'n'], ['Cur.', f => f.currency, ''], ['Why', f => secret(f.cause), 'w']], F)));
    }
    function transfers(v) {
        v.append(card('Transfers between own accounts', 'Both sides were found, so this is never counted as spending. Rows without “arrived” went to an account without statements.', table([['Kind', t => t.kind, ''], ['Sent', t => day(t.date), 'd'], ['From', t => t.from, ''], ['Amount', t => n2(t.amount), 'n'], ['Cur.', t => t.currency, ''], ['To', t => t.to, ''], ['Arrived', t => day(t.dateIn), 'd'], ['Received', t => typeof t.received === 'number' ? n2(t.received) : '', 'n'], ['Cur.', t => t.currencyIn || '', ''], ['Rate', t => t.rate ? Number(t.rate).toFixed(2) : '', 'n']], [...D.docs.transfers].sort((a, b) => (typeof b.received !== 'number') - (typeof a.received !== 'number') || String(a.date).localeCompare(String(b.date))))));
    }
    function people(v) {
        v.append(card('Family and friends', `Only ${D.year}, only money in the statements. A plus balance: you sent more than you got back. A minus balance: they sent more.`, table([['Person', l => nm(l.who), ''], ['Group', l => l.group || '', ''], ['Cur.', l => l.currency, ''], ['You sent', l => n2(l.sent || 0), 'n'], ['You received', l => n2(l.received || 0), 'n'], ['Balance', l => n2(l.net || 0), 'n'], ['Status', l => l.status ? badge(l.status, !/collect|check/i.test(l.status)) : '', ''], ['Note', l => secret(l.note), 'w']], S.ledgerOf(D))));
    }

    /* ---------- plan ---------- */
    function plan(v) {
        const R = S.planRows(D), s = S.planSums(R), M = S.planMonths(D, R), y = D.year + 1; if (!R.length) { v.append(card(`Plan ${y}`, 'This file has no plan.')); return; }
        v.append(el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-2', kpi('Income each month', m0(s.income, D.base), 'An estimate'), kpi('Planned spending each month', m0(s.plan, D.base), `In ${D.year}: ${n0(s.spentMonth)} a month`), kpi('Left each month', m0(s.left, D.base), `${n0(s.left * 12)} in one year, if you follow the plan`)));
        const input = r => { const i = attr(el('input', 'inp nospin !w-24 text-right'), { type: priv() ? 'text' : 'number', min: 0, step: 'any', 'data-plan': r.id, 'aria-label': `Plan ${y}, a month: ${r.name}` }); if (priv()) { i.value = '••••'; i.disabled = true; return i; } i.value = r.amount; if (r.changed) i.classList.add('!border-sky-500'); return on(i, 'change', () => { S.setPlan(ctx.db(), D.year, r.id, i.value === '' ? '' : Number(i.value)); saved(); refresh(); setTimeout(() => { const a = document.activeElement, id = a && a.dataset ? a.dataset.plan : null, x = scrollY; body(); if (id) { const n = view.querySelector(`[data-plan="${CSS.escape(id)}"]`); if (n) { n.focus({ preventScroll: true }); n.select(); } } scrollTo(0, x); }, 0); }); };
        v.append(card(`What you spent in ${D.year}, and the plan for ${y}`, `Amounts in ${D.base}. Change any number and it is saved. Empty the box to get the first number back. One-time things of ${D.year} are not in the plan.`,
            table([['What', r => r.name, ''], [`Total ${D.year}`, r => n0(r.total), 'n'], ['One-time part', r => r.oneTime ? n0(r.oneTime) : '', 'n'], [`${D.year}, a month`, r => n0(r.month), 'n'], [`Plan ${y}, a month`, r => r.kind === 'line' ? input(r) : n0(r.amount), 'n'], [`Plan ${y}, a year`, r => n0(r.year), 'n'], ['How the number was made', r => el('span', 'text-slate-400', secret(r.note)), 'w']], R, { row: r => r.kind === 'group' ? 'bg-slate-800/60 font-bold text-white' : '' })),
            card(`${y}, month by month`, `January starts with the money left from December ${D.year}, minus card bills that are due. Rent, insurance and other dated bills are in their own months.`, table([['Month', m => mon(m.month), 'd'], ['Income', m => n0(m.income), 'n'], ['Usual spending', m => n0(m.usual), 'n'], ['Bills of this month', m => m.dated ? n0(m.dated) : '', 'n'], ['Left', m => n0(m.left), 'n'], ['Money at the end', m => el('b', m.balance < 0 ? 'text-red-300' : '', n0(m.balance)), 'n'], ['Which bills', m => m.names, 'w']], M)));
        if (D.docs.start.length) v.append(card(`Where you start in ${y}`, 'Minus means you have to pay it.', table([['What', r => r.item, ''], ['Amount', r => n0(r.amount), 'n'], ['Note', r => secret(r.note), 'w']], D.docs.start)));
        if (D.docs.bigBills.length) v.append(card('Big bills to keep money ready for', `Dates and amounts from ${D.year}. They may come again near the same date.`, table([[`Paid in ${D.year} on`, r => day(r.date), 'd'], ['Bill', r => nm(r.name), ''], ['Amount', r => n2(r.amount), 'n'], ['Cur.', r => r.currency, ''], ['In ' + D.base, r => n0(r.base ?? r.amount), 'n']], D.docs.bigBills)));
    }

    /* ---------- questions, years, prompt ---------- */
    function questions(v) {
        const Q = D.docs.questions; if (!Q.length) { v.append(card('Questions', 'No open questions.')); return; }
        v.append(card('Questions', 'Pick a category and press Save. The totals change at once.', ...Q.map(q => {
            const a = (() => { try { return JSON.parse(D.edits.answer[q.id] || '{}'); } catch (e) { return {}; } })(), n = D.lines.filter(t => t.question === q.id).length, s = select([['', 'Not answered'], ...choices()], a.category || '', () => { }, 'Category'), note = attr(el('input', 'inp'), { type: 'text', maxlength: 500, placeholder: 'Note (optional)', 'aria-label': 'Note' }); note.value = a.note || '';
            return el('div', 'border-t border-slate-800 pt-3 space-y-2 text-xs', el('div', '', el('b', 'text-slate-100', secret(q.title)), ' ', a.category || a.note ? badge('Answered', true) : '', el('p', 'text-slate-300 mt-1', secret(q.question)), el('p', 'text-slate-400', secret(q.amounts), ` · ${n} line${n === 1 ? '' : 's'}`)),
                el('div', 'grid sm:grid-cols-[14rem_1fr_auto_auto] gap-2', s, note, btn('btn-em', 'Save', () => { S.answer(ctx.db(), D, q.id, s.value, note.value.trim()); if (saved()) ctx.toast('Saved.'); refresh(); body(); }, 'fa-check'), n ? btn('btn-ghost', 'See the lines', () => { st.f = Object.assign(S.BLANK(D.year), { question: q.id }); st.tab = 'lines'; draw(); }) : null));
        })));
    }
    function compare(v) {
        const list = YEARS.map(y => S.readYear(ctx.db(), y.year)).filter(d => d && d.base === D.base).sort((a, b) => a.year - b.year), rows = S.compareYears(list), last = list[list.length - 1], prev = list[list.length - 2];
        const T = list.map(d => { const t = S.totals(d.lines.filter(x => x.date.startsWith(d.year + '-'))), b = S.balances(d); return { y: d.year, t, b, to: d.info.covers && d.info.covers.to }; });
        v.append(card(`All years (${D.base})`, 'A year that is not complete is lower than it should be. Look at “Data up to”.', table([['Year', x => String(x.y), 'd'], ['Data up to', x => day(x.to), 'd'], ['Left from the year before', x => n0(x.b.bankStart), 'n'], ['Money in', x => n0(x.t.moneyIn), 'n'], ['Spending', x => n0(x.t.spending), 'n'], ['In the bank at the end', x => n0(x.b.bankEnd), 'n']], T)),
            card('Spending by category', '', table([['Category', r => r.category, ''], ...list.map(d => [String(d.year), r => r.years[d.year] ? n0(r.years[d.year]) : '', 'n']), ...(prev ? [[`Change ${prev.year} → ${last.year}`, r => { const c = (r.years[last.year] || 0) - (r.years[prev.year] || 0); return (c > 0 ? '+' : '') + n0(c); }, 'n']] : [])], rows, { foot: ['All', ...list.map(d => n0(rows.reduce((s, r) => s + (r.years[d.year] || 0), 0))), ...(prev ? [''] : [])] })));
    }
    function promptTab(v) {
        const now = ctx.today().slice(0, 4) | 0, ys = YEARS.map(y => y.year), next = ys.length ? Math.max(...ys) + 1 : now, opts = [...new Set([next, ...ys, now, ...(ys.length ? [Math.min(...ys) - 1] : [now - 1])])].sort((a, b) => b - a); if (!opts.includes(st.promptYear)) st.promptYear = next;
        const text = S.prompt(st.promptYear, YEARS.map(y => S.readYear(ctx.db(), y.year))), box = attr(el('textarea', 'inp !text-[11px] font-mono leading-relaxed'), { readonly: '', rows: 18, 'aria-label': 'Prompt', spellcheck: 'false' }); box.value = priv() ? 'Hidden while amounts and names are masked. The Copy button still copies the full prompt.' : text;
        const copy = async () => { let ok = false; try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { const t = el('textarea', 'fixed opacity-0'); t.value = text; document.body.append(t); t.select(); try { ok = document.execCommand('copy'); } catch (_) { } t.remove(); } ctx.toast(ok ? 'Prompt copied. Paste it in a new Claude chat.' : 'Could not copy. Select the text and copy it.', ok ? 'success' : 'error'); };
        v.append(card('AI prompt for a yearly file', 'Copy this prompt into a new Claude chat and give it the statements of that year. It uses the same method, names and categories, and goes on from the last balances.', el('div', 'flex flex-wrap items-end gap-2', el('div', 'w-40', field('For which year', select(opts.map(y => [y, ys.includes(y) ? `${y} (make again)` : String(y)]), st.promptYear, x => { st.promptYear = +x; body(); }, 'For which year'))), btn('btn-em', 'Copy prompt', copy, 'fa-copy', { id: 'copyPrompt' }), btn('btn-ghost', 'Save as text', () => save(new Blob([text], { type: 'text/plain;charset=utf-8' }), `spending_prompt_${st.promptYear}.txt`), 'fa-download')), box,
            el('ol', 'list-decimal pl-5 text-xs text-slate-300 space-y-1', el('li', '', 'Put the statements of the year in your folder, or attach them in the chat.'), el('li', '', 'Paste the prompt. Answer the questions.'), el('li', '', 'You get one .json file. Press “Load file” here and choose it.'), el('li', '', 'Look at Balances → Checks. All must be green.')), el('p', 'text-xs text-amber-300', icon('fa-lock'), ' The prompt has your shops, names and balances inside. Give it only to an AI chat that you trust.')));
    }

    /* ---------- used by app.js ---------- */
    window.Spending = {
        // ctx: { db(), save() -> bool, toast(text, type), privacy(), nm(text), today() }
        mount(target, c) { root = target; ctx = c; refresh(); draw(); },
        unmount() { charts.forEach(c => { try { c.destroy(); } catch (e) { } }); charts = []; if (root) root.replaceChildren(); root = null; view = null; },
        reload() { if (root) { refresh(); draw(); } },
        store(c, data) { ctx = ctx || c; return store(data, true); }
    };
})();
