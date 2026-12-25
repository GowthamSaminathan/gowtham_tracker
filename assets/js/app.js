/* app.js - Alpine component. All date/status/SQL logic lives in core.js (window.Core). */
(function () {
    'use strict';
    const C = window.Core, SP = window.SpendCore, Spending = window.Spending;
    const LS_PRIV = 'tracker_privacy', LS_DEMO_OFF = 'tracker_demo_off', SS_DEMO = 'tracker_demo', MASK = '••••';
    let PRIV = false;                               // mirrors the component's privacy switch for Chart.js callbacks
    const LS_KEY = 'sqlite_db_b64', LS_REJECTED = 'sqlite_db_rejected_backup', LS_DASH = 'tracker_dash_v1', LS_THEME = 'tracker_theme';   // LS_THEME mirrors the DB setting so the theme is right before the DB loads
    const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`; };   // local time, file-name safe
    const COLOR = { obl: '#3987e5', act: '#d95926', prev: '#94a3b8' };     // validated pair: blue = obligations, orange = actual spend (same meaning everywhere)
    const REUSE = {};                                                       // keeps the SAME array object while its contents are unchanged, so x-for lists do not re-render
    const stable = (key, arr) => { const p = REUSE[key]; if (p && p.length === arr.length && p.every((v, i) => v === arr[i])) return p; return (REUSE[key] = arr); };
    const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
    let db = null, SQLMod = null, SCRATCH = null;   // SCRATCH: throw-away copy of the in-memory Expense Log, queried while edits are unsaved
    const MEMO = {}, CH = {};                       // memo cache + Chart.js instances (kept OUT of Alpine's reactive proxies)

    const store = {
        get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
        set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
        del(k) { try { localStorage.removeItem(k); } catch (e) { } }
    };
    const toB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
    const fromB64 = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));
    const fmtNum = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtMoney = (v, c) => (c ? c + ' ' : '') + fmtNum(v);
    // Amount fields show "4,500.00" while not being edited and the plain number while focused.
    const fmtAmt = v => (v === '' || v === null || v === undefined) ? '' : (Number.isFinite(Number(v)) && String(v).trim() !== '' ? fmtNum(v) : String(v));
    const parseAmt = s => { const t = String(s ?? '').replace(/[,\s]/g, ''); if (t === '') return ''; return /^\d*\.?\d*$/.test(t) && Number.isFinite(Number(t)) ? Number(t) : String(s); };
    const clean = r => { for (const k in r) if (r[k] === null) r[k] = ''; return r; };
    const TABLE = { c: 'commitments', l: 'expense_logs', e: 'events' };
    // Single-row write operations ([sql, params]) used when auto-save is off, so only the row an action touched is saved.
    const opRow = (t, r) => [C.UPSERT(t), C.dbValues(t, r)];
    const opDel = (t, id) => [`DELETE FROM ${t} WHERE id = ?`, [Number(id)]];
    const opFlags = c => ['UPDATE commitments SET pausedMonth = ?, archived = ? WHERE id = ?', [C.isMonthKey(c.pausedMonth) ? c.pausedMonth : null, C.isArchived(c) ? 1 : 0, Number(c.id)]];
    const SKIP_INS = 'INSERT OR REPLACE INTO skips (commitmentId, commitmentDate) VALUES (?, ?)';
    const BLANK_LF = () => ({ q: '', actualFrom: '', actualTo: '', commitFrom: '', commitTo: '', category: 'All', currency: 'All', method: 'All', link: 'any', minAmt: '', maxAmt: '' });
    // Ranges of the dashboard "Due dates & still to pay" card: the dashboard window, or a period starting today.
    const DUE_RANGES = [['window', 'This dashboard window'], ['month', 'Today → end of this month'], ['d7', 'Next 7 days'], ['d14', 'Next 14 days'], ['d30', 'Next 30 days'], ['d60', 'Next 60 days'], ['d90', 'Next 90 days']];
    const DUE_STATUS = ['All', 'Unpaid', 'Overdue', 'Pending', 'Paid', 'Paused', 'Skipped'];
    const BLANK_DUEF = () => ({ q: '', cat: 'All', cid: 'All', min: '', max: '', overdue: false, curs: [] });      // curs: [] = every currency
    const BLANK_EF = () => ({ q: '', kind: 'All', status: 'All', repeat: 'All', priority: 'All', from: '', to: '', showDone: true });
    // Status filter of the Events tab: one choice covers the matching task and event states.
    const EV_STATUS = { All: null, Overdue: ['Overdue'], Today: ['Due today', 'Today'], Coming: ['Open', 'Upcoming'], Done: ['Done'], Over: ['Ended', 'Past'] };
    // CSV writing. Text that a spreadsheet would run as a formula is prefixed with ' ; quotes, commas and line breaks are quoted.
    const csvCell = v => { if (v === null || v === undefined) return ''; let s = String(v); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csvSave = (rows, name) => download(new Blob(['\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), name);
    const download = (blob, name) => {
        const url = URL.createObjectURL(blob), a = document.createElement('a');
        a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500);
    };
    async function getSQL() {
        if (SQLMod) return SQLMod;
        if (typeof window.initSqlJs !== 'function') throw new Error('SQL engine files not found. Keep the "assets" folder next to index.html.');
        const cfg = window.SQL_WASM_BASE64 ? { wasmBinary: fromB64(window.SQL_WASM_BASE64).buffer } : { locateFile: f => 'assets/js/' + f };
        try { SQLMod = await window.initSqlJs(cfg); } catch (e) { throw new Error('Could not start the SQL engine (' + (e.message || e) + ').'); }
        window.SQL_WASM_BASE64 = null;
        return SQLMod;
    }

    /* Combobox: free-text input with a tappable suggestion list. Used instead of <input list> + <datalist>, which iOS
     * does not open on tap and Android filters down to the text already typed (so it looked broken on phones).
     * Usage: <div x-data="combo('categoryOptions')" x-modelable="value" x-model="row.category" x-bind="root"> ... */
    window.combo = function (src) {
        return {
            value: '', open: false, hi: -1, typed: false,
            opts(all) {
                const q = String(this.value || '').trim().toLowerCase(), list = Array.isArray(all) ? all : [];
                return (this.typed && q ? list.filter(o => String(o).toLowerCase().includes(q)) : list).slice(0, 60);
            },
            list() { return this.opts(this[src]); },
            show() { if (!this.open) { this.open = true; this.typed = false; this.hi = -1; } },
            input() { const r = this.$root; return r ? r.querySelector('input') : null; },
            pick(o) {
                const i = this.input();             // look it up before closing: the list (and this option) is removed on close
                this.value = o; this.open = false; this.typed = false; this.hi = -1;
                this.$nextTick(() => { if (i) i.dispatchEvent(new Event('change', { bubbles: true })); });   // lets the page mark the row as edited
            },
            root: {
                ['@click.outside']() { this.open = false; },
                ['@keydown.escape'](e) { if (this.open) { this.open = false; e.stopPropagation(); } }
            },
            field: {
                type: 'text', autocomplete: 'off', role: 'combobox', 'aria-autocomplete': 'list',
                [':aria-expanded']() { return this.open ? 'true' : 'false'; },
                ['@focus']() { this.show(); }, ['@click']() { this.show(); },
                ['@input']() { this.typed = true; this.open = true; this.hi = -1; },
                ['@keydown.down.prevent']() { const n = this.list().length; if (n) { this.open = true; this.hi = (this.hi + 1) % n; } },
                ['@keydown.up.prevent']() { const n = this.list().length; if (n) { this.open = true; this.hi = (this.hi - 1 + n) % n; } },
                ['@keydown.enter'](e) { const o = this.list()[this.hi]; if (this.open && o !== undefined) { e.preventDefault(); this.pick(o); } },
                ['@keydown.tab']() { this.open = false; }
            },
            toggle: {
                type: 'button', tabindex: '-1',
                ['@click']() { if (this.open) this.open = false; else { const i = this.input(); this.show(); if (i) i.focus(); } }
            }
        };
    };

    window.trackerApp = function () {
        const t0 = C.todayISO(), [y0, m0] = C.ymd(t0);
        return {
            tab: 'dashboard', monthNames: C.MONTH_NAMES, frequencies: C.ENUMS.frequency, repeatUnits: C.ENUMS.repeatUnit,
            currencies: ['AED', 'INR', 'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'SAR', 'QAR'],
            categories: ['Utilities', 'EMI / Loan', 'Savings', 'Subscriptions', 'Insurance', 'Rent', 'Groceries', 'Travel', 'Health', 'Other'],
            methods: ['Cash', 'Card', 'Credit card', 'Bank Transfer', 'Auto-debit', 'UPI'],
            commitments: [], expenseLogs: [], events: [], rev: 0, clock: Date.now(),
            selectedRowIds: [], cView: [], eView: [], lView: { ids: [], total: 0, totals: [] }, flashId: null,
            f: { search: '', frequency: 'All', currency: 'All', status: 'All', sortBy: 'due', dueFrom: '', dueTo: '' }, showFilters: false, showLogFilters: false,
            lf: BLANK_LF(), payView: 'active',
            ls: [{ col: 'actualDate', dir: 'desc' }, { col: 'amount', dir: 'desc' }, { col: '', dir: 'asc' }],
            sortCols: [['actualDate', 'Actual date'], ['commitmentDate', 'Commitment date'], ['item', 'Description'], ['category', 'Category'], ['amount', 'Amount'], ['currency', 'Currency'], ['method', 'Method'], ['linked', 'Linked']],
            lPage: 0, lPageSize: 25, lStale: false,
            ef: BLANK_EF(), showEvFilters: false, evImport: { show: false, name: '', rows: [], skipped: [], dupes: 0 },
            dash: { mode: 'this', fromM: m0, fromY: y0, toM: m0, toY: y0, year: y0 }, dueRange: 'window', dueRanges: DUE_RANGES, dueF: BLANK_DUEF(), dueSel: [], showDueFilters: false, bdMode: 'auto', bdGroup: 'category',
            settings: { autoSave: false, theme: 'system', dbName: '', lastExport: '', exportPending: false }, sysDark: true, appVersion: '8.4.0',
            modal: { show: false, kind: 'c', isNew: false, item: null, orig: null },
            toast: { show: false, message: '', type: 'success' },
            dueFilter: 'All', colors: COLOR, lSel: [], note: { show: false, title: '', text: '', draft: '', k: '', row: null },
            loading: true, loadError: '', saveState: 'saved', isDesktop: true,
            _saveTimer: null, _toastTimer: null, _logTimer: null,
            fmtDate: C.fmtDate, fmtAmt, parseAmt,
            privacy: false, demo: false, skips: [], dueOpen: '', spendYears: 0,
            /* Privacy mask: amounts become "AED ••••" and payment names keep only their first letters ("Re••••").
             * It is a display setting of this browser only - the data, exports and backups are never changed. */
            money(v, c) { return this.privacy ? (c ? c + ' ' : '') + MASK : fmtMoney(v, c); },
            nm(v) { const t = String(v ?? ''); if (!this.privacy || !t) return t; const keep = t.length > 4 ? 2 : 1; return t.slice(0, keep) + '•'.repeat(Math.min(Math.max(t.length - keep, 3), 6)); },
            togglePrivacy() {
                this.privacy = !this.privacy; PRIV = this.privacy; store.set(LS_PRIV, this.privacy ? '1' : '0');
                if (this.tab === 'dashboard') { this.destroyCharts(); this.$nextTick(() => this.drawCharts()); }
                Spending.reload();
                this.showToast(this.privacy ? 'Amounts and payment names are masked on this device.' : 'Amounts and names are visible again.', 'info');
            },

            /* ============================== boot ============================== */
            async initDB() {
                if (window.matchMedia) {
                    const mq = window.matchMedia('(min-width: 1024px)'); this.isDesktop = mq.matches; mq.addEventListener('change', e => { this.isDesktop = e.matches; });
                    const md = window.matchMedia('(prefers-color-scheme: dark)'); this.sysDark = md.matches; md.addEventListener('change', e => { this.sysDark = e.matches; this.applyTheme(); });
                }
                this.privacy = PRIV = store.get(LS_PRIV) === '1';
                this.cloudInit();
                const lt = store.get(LS_THEME); if (C.SETTINGS.theme.ok(String(lt))) this.settings.theme = lt;     // until the DB is open
                this.applyTheme();
                document.addEventListener('visibilitychange', () => { if (document.hidden) this.flush(); else { this.clock = Date.now(); this.rev++; } });      // hidden: a phone may close the app now, so save typed edits (auto-save on)
                window.addEventListener('storage', e => { if (e.key === LS_KEY && e.newValue) this.otherTabSaved(); });
                let day = C.todayISO(); setInterval(() => { const d = C.todayISO(); if (d !== day) { day = d; this.clock = Date.now(); this.rev++; this.refreshEvents(); } }, 30000);      // a new day while the app stays open
                window.addEventListener('beforeunload', e => {
                    if (this.demo) return;
                    if (this.saveState === 'dirty' && db && this.settings.autoSave) this.persist({ toast: false });
                    if (this.draftCount || (this.saveState === 'dirty' && !this.settings.autoSave)) { e.preventDefault(); e.returnValue = ''; }   // unsaved rows / edits would be lost
                });
                this.$watch('f', () => this.refreshView());
                this.$watch('ef', () => this.refreshEvents());
                const rerun = () => { this.lPage = 0; clearTimeout(this._logTimer); this._logTimer = setTimeout(() => this.runLogQuery(), 250); };
                this.$watch('lf', rerun); this.$watch('ls', rerun);
                this.$watch('lPageSize', rerun);
                this.$watch('lPage', () => { clearTimeout(this._logTimer); this._logTimer = setTimeout(() => this.runLogQuery(), 30); });
                this.$watch('chartKey', () => this.$nextTick(() => this.drawCharts()));
                this.$watch('tab', t => { if (t !== 'dashboard') this.destroyCharts(); else setTimeout(() => this.drawCharts(), 40); });   // hidden dashboard does no work
                this.$watch('tab', t => { if (t === 'spending') this.$nextTick(() => this.openSpending()); else Spending.unmount(); });
                // restore the last dashboard selection (validated; never trusted blindly)
                try {
                    const sv = JSON.parse(store.get(LS_DASH) || 'null');
                    if (sv) {
                        this.dash = C.sanitizeSelection(sv.dash, C.todayISO());
                        if (DUE_RANGES.some(r => r[0] === sv.dueRange)) this.dueRange = sv.dueRange;
                        if (DUE_STATUS.includes(sv.dueStatus)) this.dueFilter = sv.dueStatus;
                        if (sv.bdMode === 'auto' || C.BREAKDOWN_MODES.includes(sv.bdMode)) this.bdMode = sv.bdMode;
                        if (sv.bdGroup === 'category' || sv.bdGroup === 'item') this.bdGroup = sv.bdGroup;
                    }
                } catch (e) { }
                ['dash', 'dueRange', 'dueFilter', 'bdMode', 'bdGroup'].forEach(k => this.$watch(k, () => this.saveDashPrefs()));
                this.$watch('dueRange', () => { this.dueSel = []; }); this.$watch('dash', () => { this.dueSel = []; });
                try {
                    const SQL = await getSQL();
                    this.demo = this.wantDemo();
                    const raw = this.demo ? null : store.get(LS_KEY);
                    let opened = false, upgraded = false;
                    if (raw) {
                        try { db = new SQL.Database(fromB64(raw)); upgraded = !!C.ensureSchema(db).upgradedFrom; opened = true; }
                        catch (e) {
                            console.error('Saved database rejected:', e); db = null;
                            if (e.code === 'NEWER_SCHEMA') throw e;            // only this page is old: leave the data alone and ask for a reload
                            // kept, never deleted. Without room for that copy nothing may be overwritten.
                            if (!store.set(LS_REJECTED, raw)) throw new Error('The data saved in this browser could not be opened, and there is no room to set it aside. Nothing was changed.');
                            if (window.CloudBackup) window.CloudBackup.forgetSync('ms');      // this device is empty now: load the OneDrive copy again instead of treating it as in step
                            this.showToast(e.code === 'OLD_SCHEMA' ? 'The data saved in this browser is in an older format, so it was set aside (not deleted). Sign in to OneDrive or import a current .db file to continue.' : 'Saved data could not be opened. A backup copy was kept and a fresh database was started.', 'error');
                        }
                    }
                    if (!opened) { db = new SQL.Database(); C.ensureSchema(db); }   // first run: completely empty
                    if (this.demo) this.seedDemo();
                    this.loadDataFromDB();
                    if (!opened || upgraded) this.persist({ toast: false, mark: false });          // not a user change
                    this.runLogQuery();
                } catch (e) { console.error(e); this.loadError = e.message || 'Failed to start the database.'; }
                finally { this.loading = false; }
                this.cloudStartup();
            },
            /* ============================== demo (sample data, in memory only) ==============================
             * Shown on the very first visit of a browser, with ?demo=1, or from Settings. The demo database lives in memory:
             * it is never written to this browser's storage and never backed up, so real data cannot be mixed with it. */
            wantDemo() {
                if (!window.TrackerDemo) return false;
                let q = null, ss = null;
                try { q = new URLSearchParams(location.search).get('demo'); } catch (e) { }
                try { ss = sessionStorage.getItem(SS_DEMO); } catch (e) { }
                if (q === '1') return true;
                if (q === '0' || ss === '0') return false;
                const B = window.CloudBackup, connected = !!B && (B.isConnected('ms') || B.isConnected('google'));
                return store.get(LS_KEY) === null && store.get(LS_REJECTED) === null && store.get(LS_DEMO_OFF) !== '1' && !connected;      // first visit only
            },
            seedDemo() {
                const d = window.TrackerDemo.build(C, C.todayISO());
                C.inTx(db, () => {
                    d.commitments.forEach(r => db.run(C.INS('commitments'), C.dbValues('commitments', r)));
                    d.logs.forEach(r => db.run(C.INS('expense_logs'), C.dbValues('expense_logs', r)));
                    d.events.forEach(r => db.run(C.INS('events'), C.dbValues('events', r)));
                    d.skips.forEach(k => db.run(SKIP_INS, [k.commitmentId, k.commitmentDate]));
                });
                const t = C.todayISO(), y = C.ymd(t)[0]; [y - 1, y].forEach(n => { const p = SP.checkFile(SP.sample(n, t)); if (p.data) SP.saveYear(db, p.data, ''); });      // two invented years for "My spending"
            },
            startDemo() {
                if (this.unsavedCount) { this.showToast('Save or discard your changes first, then open the demo.', 'info'); return; }
                location.href = location.pathname + '?demo=1';          // your own data stays untouched in this browser
            },
            exitDemo() {
                store.set(LS_DEMO_OFF, '1'); try { sessionStorage.setItem(SS_DEMO, '0'); } catch (e) { }
                location.href = location.pathname;
            },
            get demoLink() { return location.origin + location.pathname + '?demo=1'; },
            saveDashPrefs() { store.set(LS_DASH, JSON.stringify({ dash: this.dash, dueRange: this.dueRange, dueStatus: this.dueFilter, bdMode: this.bdMode, bdGroup: this.bdGroup })); },
            get draftCount() { return [this.commitments, this.expenseLogs, this.events].reduce((n, a) => n + a.filter(r => r._draft).length, 0); },
            loadDataFromDB() {
                const R = t => C.rowsOf(db, `SELECT * FROM ${t} ORDER BY id`).map(clean);
                this.commitments = R('commitments').map(r => ({ ...r, amount: C.toMoney(r.amount), every: C.everyOf(r), dueDay: C.toInt(r.dueDay) ?? '', dueMonth: C.toInt(r.dueMonth) ?? '', pausedMonth: C.isMonthKey(r.pausedMonth) ? r.pausedMonth : '', archived: r.archived ? 1 : 0 }));
                this.expenseLogs = R('expense_logs').map(r => ({ ...r, amount: C.toMoney(r.amount), commitmentId: C.toInt(r.commitmentId) ?? '' }));
                this.events = R('events').map(r => ({ ...r, repeatUnit: C.ENUMS.repeatUnit.includes(r.repeatUnit) ? r.repeatUnit : 'None', repeatEvery: C.toInt(r.repeatEvery) || 1, endDate: C.validISO(r.endDate) ? r.endDate : '', doneDate: C.validISO(r.doneDate) ? r.doneDate : '', priority: C.priorityOf(r) }));
                try { this.skips = C.rowsOf(db, 'SELECT commitmentId, commitmentDate FROM skips').filter(k => C.toInt(k.commitmentId) && C.validISO(k.commitmentDate)); } catch (e) { this.skips = []; }
                this.selectedRowIds = []; this.lSel = []; this.dueSel = []; this.dueOpen = '';
                this.loadSettings();
                this.rev++;
                this.refreshView(); this.refreshEvents();
                this.spendYears = SP.listYears(db).length; Spending.reload();
            },
            /* ============================== My spending (spending.js) ==============================
             * Yearly bank and card data in its own tables (spend_*). persist() rewrites only the tables of this file, so it never touches them. */
            spendCtx() {
                return {
                    db: () => db, privacy: () => this.privacy, nm: v => this.nm(v), today: () => C.todayISO(), toast: (m, t) => this.showToast(m, t || 'success'),
                    save: () => { try { C.writeSetting(db, 'exportPending', '1'); this.settings.exportPending = true; } catch (e) { return false; } this.spendYears = SP.listYears(db).length; return this.writeStore(true); }
                };
            },
            openSpending() { const e = document.getElementById('spendRoot'); if (e && db) Spending.mount(e, this.spendCtx()); },

            /* ============================== persistence ============================== */
            persist(opts = {}) {
                const { toast = true, mark = true } = opts;
                clearTimeout(this._saveTimer);
                if (!db) return false;
                try {
                    C.inTx(db, () => {
                        ['commitments', 'expense_logs', 'events', 'skips'].forEach(t => db.run(`DELETE FROM ${t}`));
                        const live = new Set(this.commitments.filter(r => !r._draft).map(r => Number(r.id)));
                        this.skips.forEach(k => { if (live.has(Number(k.commitmentId))) db.run(SKIP_INS, [Number(k.commitmentId), k.commitmentDate]); });
                        this.commitments.filter(r => !r._draft).forEach(r => db.run(C.INS('commitments'), C.dbValues('commitments', r)));
                        this.expenseLogs.filter(r => !r._draft).forEach(r => db.run(C.INS('expense_logs'), C.dbValues('expense_logs', r)));
                        this.events.filter(r => !r._draft).forEach(r => db.run(C.INS('events'), C.dbValues('events', r)));
                        if (mark) C.writeSetting(db, 'exportPending', '1');
                    });
                    if (mark) this.settings.exportPending = true;
                    if (this.demo) { this.saveState = 'saved'; if (toast) this.showToast('Demo: changes last until this page is closed or reloaded.', 'info'); return true; }      // the demo is never written to storage
                    if (!store.set(LS_KEY, toB64(db.export()))) { this.saveState = 'error'; this.showToast('Browser storage is full or blocked. Use "Export DB" to keep a backup.', 'error'); return false; }
                    this.saveState = 'saved';
                    if (mark) this.cloudSchedule(!!opts.now);
                    if (toast) this.showToast('Database saved!');
                    return true;
                } catch (e) { console.error(e); this.saveState = 'error'; this.showToast('Save failed: ' + e.message, 'error'); return false; }
            },
            /* Explicit actions (Mark paid, Save row, Delete, Pause, Archive, form "Save") are always saved straight away.
             * Auto-save ON : the whole in-memory state is written, and typing in a table is saved ~1 s after the last key.
             * Auto-save OFF: only the rows the action touched are written; edits typed in tables stay "unsaved" until
             *                Save DB / Save is pressed (the header shows it, and closing the tab asks first).          */
            save(ops) {
                if (this.settings.autoSave) return this.persist({ toast: false });
                if (!db) return false;
                try { C.inTx(db, () => { ops.forEach(([sql, params]) => db.run(sql, params || [])); C.writeSetting(db, 'exportPending', '1'); }); }
                catch (e) { console.error(e); this.saveState = 'error'; this.showToast('Save failed: ' + e.message, 'error'); return false; }
                this.settings.exportPending = true;
                return this.writeStore(true);             // explicit actions (Save, Mark paid, ...) go to the cloud straight away
            },
            writeStore(now) {
                if (this.demo) { if (this.saveState !== 'dirty') this.saveState = 'saved'; return true; }
                if (!store.set(LS_KEY, toB64(db.export()))) { this.saveState = 'error'; this.showToast('Browser storage is full or blocked. Use "Export DB" to keep a backup.', 'error'); return false; }
                if (this.saveState !== 'dirty') this.saveState = 'saved';
                this.cloudSchedule(!!now);
                return true;
            },
            // Something is open or typed that is not saved yet, so the data under it must not be replaced.
            get editing() { return this.editorOpen || !!this.draftCount || this.saveState === 'dirty'; },
            get editorOpen() { return this.modal.show || this.note.show || this.evImport.show; },
            // Another tab of this browser saved: show its data here, or this tab would write its older copy back later.
            otherTabSaved() {
                if (this.demo || !db || !SQLMod) return;
                if (this.editing) { this.showToast('This tracker was changed in another tab. Reload this tab before you save here, or the other change is lost.', 'error'); return; }
                const prev = db;
                try {
                    const next = new SQLMod.Database(fromB64(store.get(LS_KEY))); C.ensureSchema(next);
                    db = next; this.loadDataFromDB(); this.saveState = 'saved'; this.runLogQuery(); prev.close();
                } catch (e) { db = prev; console.error('Could not read the change of the other tab:', e); }
            },
            touch() { this.saveState = 'dirty'; clearTimeout(this._saveTimer); if (this.settings.autoSave) this._saveTimer = setTimeout(() => this.persist({ toast: false }), 800); },
            flush() { if (this.settings.autoSave && this.saveState === 'dirty') this.persist({ toast: false }); },
            // The Expense Log is filtered by SQL. While table edits are unsaved, query a throw-away copy of the in-memory rows
            // instead of the saved database, so filters and sorting match what is on screen without saving anything.
            queryDb() {
                if (this.saveState !== 'dirty' || !SQLMod) return db;
                if (SCRATCH && SCRATCH.rev === this.rev) return SCRATCH.db;
                if (SCRATCH) { try { SCRATCH.db.close(); } catch (e) { } }
                const s = new SQLMod.Database(); C.createSchema(s);
                C.inTx(s, () => this.expenseLogs.forEach(r => { if (!r._draft) s.run(C.INS('expense_logs'), C.dbValues('expense_logs', r)); }));
                SCRATCH = { rev: this.rev, db: s };
                return s;
            },
            // Typing in a row never re-sorts anything: it only marks the data as changed (and auto-saves if that is on).
            onEdit(e) {
                if (e.target.closest && e.target.closest('[data-nosave]')) return;
                this.rev++; this.touch(); if (this.tab === 'log') this.lStale = true;
            },
            get saveLabel() { return { saved: 'All changes saved', dirty: this.settings.autoSave ? 'Saving…' : 'Unsaved changes', error: 'Save failed – export a backup' }[this.saveState]; },

            /* ============================== settings (stored in the DB "settings" table) ============================== */
            loadSettings() {
                const s = C.readSettings(db);
                this.settings = { autoSave: s.autoSave === '1', theme: s.theme, dbName: s.dbName, lastExport: s.lastExport, exportPending: s.exportPending === '1' };
                this.applyTheme();
            },
            saveSetting(key, value) {
                if (!db) { this.showToast('The database is not open yet.', 'error'); return false; }
                try { C.writeSetting(db, key, value); } catch (e) { console.error(e); this.showToast('Could not save the setting: ' + e.message, 'error'); return false; }
                return this.writeStore();         // the saved DB never contains unsaved table edits, so this cannot leak them
            },
            setAutoSave(on) {
                on = !!on; if (on === this.settings.autoSave) return;
                if (!on) { clearTimeout(this._saveTimer); this.flush(); }       // edits typed while auto-save was on are still saved
                this.settings.autoSave = on;
                if (!this.saveSetting('autoSave', on ? '1' : '0')) { this.settings.autoSave = !on; return; }
                if (on && this.saveState === 'dirty') this.persist({ toast: false });
                this.showToast(on ? 'Auto-save is on: table edits are saved as you type.' : 'Auto-save is off: press Save to keep table edits.', 'info');
            },
            // Header: which file this data belongs to, and whether anything is unsaved / not exported yet
            get cloudOn() { return this.demo ? [] : this.cloud.providers.filter(p => p.connected); },
            get cloudName() { return this.cloudOn.map(p => p.label).join(' + '); },
            // Header badge: is the cloud copy up to date, and is it automatic?
            get cloudBadge() {
                const on = this.cloudOn; if (!on.length) return null;
                const mode = this.cloud.auto ? 'auto' : 'manual', bad = on.find(p => p.last.error), at = on.map(p => p.last.at).filter(Boolean).sort().pop();
                const t = at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
                if (this.cloud.busy) return { text: 'Backing up…', cls: 'text-sky-300', icon: 'fa-cloud-arrow-up', title: 'Uploading to ' + this.cloudName };
                if (bad) return { text: 'Backup failed', cls: 'text-red-300', icon: 'fa-triangle-exclamation', title: bad.label + ': ' + bad.last.error + '\nTap to open the cloud backup settings.' };
                if (this.cloud.conflict) return { text: 'Choose a copy', cls: 'text-amber-300', icon: 'fa-triangle-exclamation', title: 'OneDrive and this device both changed. Choose which copy to keep in the bar below. Nothing is uploaded until then.' };
                if (this.cloud.offline) return { text: 'Offline', cls: 'text-slate-400', icon: 'fa-cloud', title: 'No connection to OneDrive. Your changes are saved on this device and are backed up when you are online again.' };
                if (this.cloud.needSignin) return { text: 'Sign in to sync', cls: 'text-amber-300', icon: 'fa-cloud', title: 'The cloud sign-in expired on this device.' };
                if (this.cloud.pending || this.saveState === 'dirty') return { text: this.cloud.auto ? 'Backup pending' : 'Not backed up', cls: 'text-amber-300', icon: 'fa-cloud', title: this.cloud.auto ? 'Changes will upload in a few seconds.' : 'Auto backup is off. Use Save or Back up now.' };
                return { text: 'Backed up' + (t ? ' ' + t : '') + ' · ' + mode, cls: 'text-emerald-400', icon: 'fa-cloud-arrow-up', title: on.map(p => p.label + (p.account && p.account.name ? ' (' + p.account.name + ')' : '')).join(' + ') + ': last backup ' + this.fmtWhen(at) + '\nAuto backup is ' + (this.cloud.auto ? 'on' : 'off') };
            },
            get dbLabel() { return this.demo ? 'Demo data' : this.cloudOn.length ? this.cloudName + ' · synced copy' : (this.settings.dbName || this.settings.lastExport || 'New database (not imported)'); },
            get dbTitle() {
                const s = this.settings;
                if (this.cloudOn.length) return ['Using the ' + this.cloudName + ' copy' + this.cloudOn.map(p => p.account ? '\n' + p.label + ': ' + [p.account.name, p.account.folder].filter(Boolean).join(' · ') : '').join(''), 'Also kept: one dated copy per day (last 14)', s.dbName && s.dbName !== 'gowtham_tracker_latest.db' ? 'Last restored from: ' + s.dbName : ''].filter(Boolean).join('\n');
                return [s.dbName ? 'Imported from: ' + s.dbName : 'Not imported from a file', s.lastExport ? 'Last export: ' + s.lastExport : 'Never exported',
                    s.exportPending ? 'Saved data has changed since the last export / import' : 'Matches the last export / import'].join('\n');
            },
            get unsavedText() {
                const d = this.draftCount, dirty = this.saveState === 'dirty' && !this.settings.autoSave;
                const rows = d ? `${d} new row(s) not saved yet` : '';
                return dirty ? 'You have unsaved changes' + (rows ? ' · ' + rows : '') : rows + ' (press Save row or Save now)';
            },
            get unsavedCount() { return (this.saveState === 'dirty' ? 1 : 0) + this.draftCount; },
            // Throws away unsaved table edits and draft rows by reloading the last saved state.
            discardChanges() {
                if (!db) return;
                if (!confirm('Discard all unsaved changes' + (this.draftCount ? ` and ${this.draftCount} unsaved new row(s)` : '') + '?\nThe last saved version is reloaded.')) return;
                clearTimeout(this._saveTimer); this.closeModal(); this.note.show = false;
                this.loadDataFromDB(); this.saveState = 'saved'; this.runLogQuery();
                this.showToast('Unsaved changes discarded.', 'info');
            },
            get theme() { return this.settings.theme === 'system' ? (this.sysDark ? 'dark' : 'light') : this.settings.theme; },
            setTheme(t) {
                if (!C.SETTINGS.theme.ok(t) || t === this.settings.theme) return;
                const prev = this.settings.theme; this.settings.theme = t;
                if (!this.saveSetting('theme', t)) { this.settings.theme = prev; }
                this.applyTheme();
            },
            applyTheme() {
                const t = this.theme, el = document.documentElement;
                el.setAttribute('data-theme', t); el.style.colorScheme = t;
                store.set(LS_THEME, this.settings.theme);
                if (this.tab === 'dashboard' && !this.loading) { this.destroyCharts(); this.$nextTick(() => this.drawCharts()); }   // chart text/grid colours follow the theme
                if (!this.loading) Spending.reload();
            },
            // Manual "Save DB": validates drafts, saves, then (explicitly requested) applies sort/filter again.
            saveAll() {
                let bad = 0;
                [['c', this.commitments], ['l', this.expenseLogs], ['e', this.events]].forEach(([k, arr]) => arr.forEach(o => { if (!o._draft) return; if (this.errList(k, o).length) bad++; else delete o._draft; }));
                clearTimeout(this._saveTimer);
                this.rev++;
                if (!this.persist({ toast: false, now: true })) return;
                this.refreshView(); this.refreshEvents(); this.runLogQuery();
                this.showToast(bad ? `Saved. ${bad} draft row(s) are incomplete and were not saved yet.` : 'Database saved!', bad ? 'info' : 'success');
            },
            showToast(message, type = 'success') {
                this.toast = { show: true, message, type };
                clearTimeout(this._toastTimer);
                this._toastTimer = setTimeout(() => { this.toast.show = false; }, type === 'error' ? 6000 : 3200);
            },

            /* ============================== memo / time ============================== */
            memo(key, sig, fn) {
                this.rev; this.clock;                                     // reactive dependencies: any edit / new day invalidates
                const m = MEMO[key];
                if (m && m.rev === this.rev && m.clock === this.clock && m.sig === sig) return m.v;
                const v = fn(); MEMO[key] = { rev: this.rev, clock: this.clock, sig, v }; return v;
            },
            get today() { this.clock; return C.todayISO(); },
            newId(list) { return list.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1; },

            /* ============================== validation helpers ============================== */
            errs(k, o) { return k === 'c' ? C.validateCommitment(o) : k === 'l' ? C.validateLog(o, this.commitments) : C.validateEvent(o); },
            errList(k, o) { return Object.values(this.errs(k, o)); },
            bad(k, o, f) { return this.errs(k, o)[f] ? '!border-red-500 ring-1 ring-red-500' : ''; },
            dayList(m) { const n = C.toInt(m) ? C.daysInMonth(2024, C.toInt(m)) : 31; return Array.from({ length: n }, (_, i) => i + 1); },
            // Yearly: the day cannot exceed its month. Every-N-months keeps e.g. 31 (short months use their last day).
            fixDay(o) { if (o.frequency !== 'Yearly') return; const m = C.toInt(o.dueMonth), d = C.toInt(o.dueDay); if (m && d && d > C.daysInMonth(2024, m)) { o.dueDay = C.daysInMonth(2024, m); this.rev++; } },
            onFreqChange(o) {
                const [, sm, sd] = C.validISO(o.startDate) ? C.ymd(o.startDate) : [0, '', ''];
                if (o.frequency === 'One-Time') { o.dueDay = ''; o.dueMonth = ''; o.every = 1; if (!o.endDate) o.endDate = C.validISO(o.startDate) ? o.startDate : this.today; }
                else {
                    if (!(C.toInt(o.every) >= 1 && C.toInt(o.every) <= C.MAX_EVERY)) o.every = 1;
                    if (o.endDate && o.endDate === o.startDate) o.endDate = '';
                    if (C.toInt(o.dueDay) === null) o.dueDay = sd || 1;
                    if (C.needsDueMonth(o)) { if (C.toInt(o.dueMonth) === null) o.dueMonth = sm || ''; this.fixDay(o); }
                    else o.dueMonth = '';                               // plain monthly has no month
                }
                this.rev++;
            },

            /* ============================== option lists ============================== */
            union(base, extra) { return [...new Set([...base, ...extra].filter(Boolean))]; },
            get currencyOptions() { return this.memo('co', '', () => stable('co', this.union(this.currencies, [...this.commitments.map(c => c.currency), ...this.expenseLogs.map(l => l.currency), ...this.events.map(e => e.currency)]))); },
            get categoryOptions() { return this.memo('ca', '', () => stable('ca', this.union(this.categories, [...this.commitments.map(c => c.category), ...this.expenseLogs.map(l => l.category)]))); },
            get methodOptions() { return this.memo('me', '', () => stable('me', this.union(this.methods, [...this.commitments.map(c => c.method), ...this.expenseLogs.map(l => l.method)]))); },
            onLinkChange(l) {
                if (l.commitmentId && !l.commitmentDate) l.commitmentDate = this.dueDatesOf(l.commitmentId).find(d => d >= C.addDays(this.today, -45)) || '';
                if (!l.commitmentId) l.commitmentDate = l.commitmentDate || '';
                this.rev++;
            },

            /* ============================== commitments: status + view ============================== */
            get stInfo() {
                return this.memo('st', '', () => {
                    const paid = C.buildPaidIndex(this.expenseLogs), skips = C.buildSkipIndex(this.skips), map = {}, target = {};
                    this.commitments.forEach(c => { map[c.id] = C.statusOf(c, paid, this.today, skips); target[c.id] = C.payTarget(c, paid, this.today, skips); });
                    return { paid, skips, map, target };
                });
            },
            st(c) { return this.stInfo.map[c.id] || { status: 'Pending', missed: [], next: '', paidCount: 0, skippedCount: 0, total: 0, invalid: true, paused: false, pausedDue: [] }; },
            statusClass(c) {
                return { Overdue: 'bg-red-500/10 text-red-400', Paid: 'bg-emerald-500/10 text-emerald-400', Completed: 'bg-teal-500/10 text-teal-300', Upcoming: 'bg-slate-500/20 text-slate-300', Pending: 'bg-amber-500/10 text-amber-400', Paused: 'bg-purple-500/10 text-purple-300', Skipped: 'bg-slate-500/20 text-slate-300', Archived: 'bg-slate-500/20 text-slate-400' }[this.st(c).status];
            },
            get thisMonthKey() { return C.monthKey(this.today); },
            get thisMonthLabel() { const [y, m] = C.ymd(this.today); return `${C.MONTH_NAMES[m - 1]} ${y}`; },
            shortDate(d) { if (!C.validISO(d)) return ''; const [y, m, dd] = C.ymd(d); return `${dd} ${C.MONTH_NAMES[m - 1]}` + (y !== C.ymd(this.today)[0] ? ` ${y}` : ''); },
            isPausedNow(c) { return C.pauseActive(c, this.today); },
            statusSub(c) {
                const s = this.st(c), pz = s.paused && s.status !== 'Paused' ? ` · ${C.MONTH_NAMES[C.ymd(this.today)[1] - 1]} paused` : '';
                if (s.status === 'Archived') return 'Archived · not counted anywhere';
                if (s.status === 'Skipped') return `not required for ${this.thisMonthLabel}` + (s.next ? ` · next ${C.fmtDate(s.next)}` : '');
                if (s.status === 'Paused') return `paused for ${this.thisMonthLabel}` + (s.next ? ` · next ${C.fmtDate(s.next)}` : '');
                if (s.status === 'Overdue') return `${s.missed.length} missed · since ${C.fmtDate(s.missed[0])}` + pz;
                if (s.status === 'Completed') return s.total ? `${s.paidCount}/${s.total} paid` : 'Ended';
                if (s.status === 'Upcoming') return this.today < c.startDate ? (s.next ? `first due ${C.fmtDate(s.next)}` : `starts ${C.fmtDate(c.startDate)}`) : (s.next ? `next due ${C.fmtDate(s.next)}` : '');
                return (s.next ? `next ${C.fmtDate(s.next)}` + (s.total ? ` · ${s.paidCount}/${s.total}` : '') : '') + pz;
            },
            // What the main pay button of a row offers. Paid / Completed -> "Mark pending" (undo), paused -> "Resume", else "Mark paid".
            payState(c) {
                const s = this.st(c);
                if (c._draft || s.status === 'Archived') return { kind: 'none' };
                if (this.isPausedNow(c)) return { kind: 'resume' };
                if (s.status === 'Skipped') return { kind: 'unskip' };
                if (s.status === 'Paid' || s.status === 'Completed') return { kind: s.paidCount ? 'undo' : 'none' };
                return { kind: 'pay', date: this.stInfo.target[c.id] || '' };
            },
            unpaidThisMonth(c) {
                const [y, m] = C.ymd(this.today), paid = this.stInfo.paid, skips = this.stInfo.skips;
                return C.occurrencesOf(c, C.monthStart(y, m), C.monthEnd(y, m)).filter(d => !paid.has(C.occKey(c.id, d)) && !skips.has(C.occKey(c.id, d)));
            },
            // Commitments paused for the current month and what they leave out of this month's totals
            get pausedNow() {
                return this.memo('pn', '', () => {
                    const items = this.liveC.filter(c => !C.isArchived(c) && this.isPausedNow(c)), total = {};
                    items.forEach(c => C.addTo(total, c.currency || 'AED', C.toMoney(c.amount) * this.st(c).pausedDue.length));
                    return { items, total };
                });
            },
            get archivedCount() { return this.memo('ac', '', () => this.liveC.filter(c => C.isArchived(c)).length); },
            get activeCount() { return this.liveC.length - this.archivedCount; },
            setPayView(v) { if (v === this.payView) return; this.payView = v; this.selectedRowIds = []; this.refreshView(); },
            scheduleText(c) {
                if (c.frequency === 'One-Time') return c.endDate ? 'Due ' + C.fmtDate(c.endDate) : 'One-Time';
                const n = C.everyOf(c), mon = C.toInt(c.dueMonth) ? C.MONTH_NAMES[c.dueMonth - 1] : '';
                if (c.frequency === 'Yearly') return (n === 1 ? 'Yearly' : `Every ${n} years`) + (c.dueDay && mon ? ` · ${c.dueDay} ${mon}` : '');
                if (n === 1) return c.dueDay ? `Day ${c.dueDay} monthly` : 'Monthly';
                return `Every ${n} months` + (c.dueDay ? ` · day ${c.dueDay}` : '') + (mon ? ` from ${mon}` : '');
            },
            needsMonth(o) { return C.needsDueMonth(o); },
            rangeText(c) { return c.frequency === 'One-Time' ? '' : `${C.fmtDate(c.startDate)} → ${c.endDate ? C.fmtDate(c.endDate) : 'ongoing'}`; },
            sortedCommitmentIds() {
                const f = this.f, q = f.search.toLowerCase().trim(), info = this.stInfo.map, arch = this.payView === 'archived';
                const list = this.commitments.filter(c => !c._draft && C.isArchived(c) === arch &&
                    (!q || [c.name, c.notes, c.category].map(x => x || '').join(' ').toLowerCase().includes(q)) &&
                    (f.frequency === 'All' || c.frequency === f.frequency) && (!this.payRangeOn || this.rangeDue(c).length > 0) &&
                    (f.currency === 'All' || c.currency === f.currency) && (arch || f.status === 'All' || (info[c.id] && info[c.id].status === f.status)));
                const by = f.sortBy, nm = (a, b) => (a.name || '').localeCompare(b.name || '');
                list.sort((a, b) => {
                    if (by === 'amount') return (Number(b.amount) || 0) - (Number(a.amount) || 0) || nm(a, b);
                    if (by === 'name') return nm(a, b);
                    if (by === 'category') return (a.category || '').localeCompare(b.category || '') || nm(a, b);
                    if (by === 'start') return (a.startDate || '').localeCompare(b.startDate || '') || nm(a, b);
                    if (by === 'end') return (a.endDate || '9999').localeCompare(b.endDate || '9999') || nm(a, b);
                    const na = (info[a.id] && info[a.id].next) || '9999', nb = (info[b.id] && info[b.id].next) || '9999';      // "due": next unpaid date first
                    return na.localeCompare(nb) || nm(a, b);
                });
                return list.map(c => c.id);
            },
            refreshView() { this.rev++; const drafts = this.payView === 'active' ? this.commitments.filter(c => c._draft).map(c => c.id).reverse() : []; this.cView = [...drafts, ...this.sortedCommitmentIds()]; },
            get cRows() { const m = new Map(this.commitments.map(c => [c.id, c])); return this.cView.map(id => m.get(id)).filter(Boolean); },
            get sortPending() {      // true when re-applying sort/filter would move rows (shown as a button, never done automatically)
                return this.memo('sp', JSON.stringify(this.f) + this.cView.join(), () => {
                    const keep = this.cView.filter(id => { const c = this.commitments.find(x => x.id === id); return c && !c._draft; });
                    return JSON.stringify(keep) !== JSON.stringify(this.sortedCommitmentIds());
                });
            },
            get selectedItems() { const s = new Set(this.selectedRowIds.map(Number)); return this.cRows.filter(c => !c._draft && s.has(Number(c.id))); },
            get allSelected() { const v = this.cRows; if (!v.length) return false; const s = new Set(this.selectedRowIds.map(Number)); return v.every(c => s.has(Number(c.id))); },
            toggleSelectAll(e) {
                const ids = this.cRows.map(c => Number(c.id)), cur = this.selectedRowIds.map(Number);
                this.selectedRowIds = e.target.checked ? [...new Set([...cur, ...ids])] : cur.filter(id => !ids.includes(id));
            },
            isSel(c) { return this.selectedRowIds.some(i => Number(i) === Number(c.id)); },
            toggleSelect(c) {
                if (c._draft) return;
                const id = Number(c.id), cur = this.selectedRowIds.map(Number);
                this.selectedRowIds = cur.includes(id) ? cur.filter(i => i !== id) : [...cur, id];
            },
            // What the selection bar offers (counts per action) - the bar replaces the per-row buttons.
            get sel() {
                const items = this.selectedItems, k = c => this.payState(c).kind, one = items.length === 1 ? items[0] : null;
                return {
                    n: items.length, one,
                    pay: items.filter(c => k(c) === 'pay').length,
                    undo: items.filter(c => k(c) === 'undo').length,
                    resume: items.filter(c => k(c) === 'resume').length,
                    skip: items.filter(c => k(c) === 'pay' && this.payState(c).date).length,
                    unskip: items.filter(c => k(c) === 'unskip').length,
                    pause: items.filter(c => k(c) === 'pay' && this.unpaidThisMonth(c).length).length,
                    undoOld: one && k(one) === 'pay' && this.st(one).paidCount > 0,      // single row: undo an older payment
                    unskipOld: one && k(one) !== 'unskip' && !C.isArchived(one) ? this.lastSkip(one) : '',      // single row: an earlier "not required" can be undone too
                    date: one && k(one) === 'pay' ? this.payState(one).date : ''
                };
            },
            clearSelection() { this.selectedRowIds = []; },
            daysTo(d) { return C.daysBetween(this.today, d); },
            // Note viewer / editor. With a row (k = c | l | e) the text can be changed and is saved straight away.
            showNote(title, text, k, row) { const t = String(text || ''); this.note = { show: true, title: title || 'Note', text: t, draft: t, k: k || '', row: row || null }; },
            saveNote() {
                const n = this.note, row = n.row; if (!row) { n.show = false; return; }
                row.notes = n.draft; this.rev++; n.show = false;
                if (row._draft) return;                                   // a new row is saved with "Save row"
                if (this.save([opRow(TABLE[n.k], row)])) this.showToast('Note saved.');
            },
            get selectedTotalsDisplay() { return this.fmtMap(this.sumBy(this.selectedItems)).replace(/\n/g, ' + '); },
            flash(id) { this.flashId = id; this.$nextTick(() => { const el = document.querySelector(`[data-row="${id}"]`); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }); setTimeout(() => { if (this.flashId === id) this.flashId = null; }, 2200); },

            /* ============================== commitments: CRUD + payments ============================== */
            blank(k) {
                const t = this.today;
                return k === 'c' ? { name: '', category: '', amount: '', currency: 'AED', frequency: 'Monthly', every: 1, dueDay: C.ymd(t)[2], dueMonth: '', startDate: t, endDate: '', method: '', notes: '', pausedMonth: '', archived: 0 }
                    : k === 'l' ? { actualDate: t, commitmentDate: '', commitmentId: '', category: '', item: '', amount: '', currency: 'AED', method: '', notes: '' }
                        : { title: '', kind: 'Task', eventDate: t, repeatUnit: 'None', repeatEvery: 1, endDate: '', doneDate: '', notes: '', priority: 0 };
            },
            arrOf(k) { return k === 'c' ? 'commitments' : k === 'l' ? 'expenseLogs' : 'events'; },
            // Desktop: inline draft pinned on top (never sorted). Mobile: full-screen form, row is created on Save.
            addRow(k) {
                if (k === 'c') { this.f = { search: '', frequency: 'All', currency: 'All', status: 'All', sortBy: this.f.sortBy, dueFrom: '', dueTo: '' }; this.setPayView('active'); }
                if (!this.isDesktop) { this.openModal(k, this.blank(k), true); return; }
                const arr = this[this.arrOf(k)], o = { id: this.newId(arr), ...this.blank(k), _draft: true };
                arr.unshift(o);
                if (k === 'c') this.cView.unshift(o.id); else if (k === 'e') this.eView.unshift(o.id); else { this.lView.ids.unshift(o.id); }
                this.rev++;
                this.$nextTick(() => { const el = document.querySelector(`[data-row="${o.id}"] input:not([type=checkbox])`); if (el) el.focus(); });
            },
            // "Save row": validates, commits the draft and (since the user submitted) re-applies sort/filter and highlights the row.
            saveRow(k, o) {
                const e = this.errList(k, o);
                if (e.length) { this.showToast('Please fix: ' + e.join(', '), 'error'); return false; }
                delete o._draft; this.rev++;
                if (!this.save([opRow(TABLE[k], o)])) { o._draft = true; return false; }
                if (k === 'c') this.refreshView(); else if (k === 'e') this.refreshEvents(); else this.runLogQuery();
                this.flash(o.id); this.showToast('Saved.');
                return true;
            },
            discardDraft(k, o) {
                const key = this.arrOf(k); this[key] = this[key].filter(x => x.id !== o.id);
                if (k === 'c') this.cView = this.cView.filter(i => i !== o.id); else if (k === 'e') this.eView = this.eView.filter(i => i !== o.id); else this.lView.ids = this.lView.ids.filter(i => i !== o.id);
                this.rev++;
            },
            deleteRow(k, o) {
                if (o._draft) { this.discardDraft(k, o); return true; }
                const label = k === 'c' ? o.name : k === 'l' ? o.item : o.title;
                const extra = k === 'c' && this.expenseLogs.some(l => Number(l.commitmentId) === Number(o.id)) ? '\nIts payment history in the Expense Log is kept (unlinked).' : '';
                if (!confirm(`Delete "${label || 'this row'}"?${extra}`)) return false;
                if (k === 'c') { this.expenseLogs.forEach(l => { if (Number(l.commitmentId) === Number(o.id)) l.commitmentId = ''; }); this.selectedRowIds = this.selectedRowIds.filter(i => Number(i) !== Number(o.id)); }
                const key = this.arrOf(k); this[key] = this[key].filter(x => x.id !== o.id);
                if (k === 'l') this.lSel = this.lSel.filter(i => i !== Number(o.id));
                this.rev++;
                const ops = [opDel(TABLE[k], o.id)];
                if (k === 'c') { ops.push(['UPDATE expense_logs SET commitmentId = NULL WHERE commitmentId = ?', [Number(o.id)]], ['DELETE FROM skips WHERE commitmentId = ?', [Number(o.id)]]); this.skips = this.skips.filter(x => Number(x.commitmentId) !== Number(o.id)); }
                if (this.save(ops)) { if (k === 'c') this.refreshView(); else if (k === 'e') this.refreshEvents(); else this.runLogQuery(); this.showToast('Deleted.'); }
                return true;
            },
            // ----- modal (mobile + "Edit" on desktop) -----
            openModal(k, o, isNew = false) { this.modal = { show: true, kind: k, isNew, orig: isNew ? null : o, item: { ...o } }; },
            closeModal() { this.modal.show = false; },     // item/orig stay until the next open so the closing form never reads null
            scheduleChanged(a, b) { return ['frequency', 'every', 'dueDay', 'dueMonth', 'startDate', 'endDate'].some(f => String(a[f] ?? '') !== String(b[f] ?? '')); },
            saveModal(thenPay = false) {
                const { kind: k, isNew, orig, item } = this.modal;
                const e = this.errList(k, item);
                if (e.length) { this.showToast('Please fix: ' + e.join(', '), 'error'); return; }
                if (k === 'c' && !isNew && this.scheduleChanged(orig, item) && this.expenseLogs.some(l => Number(l.commitmentId) === Number(orig.id)) &&
                    !confirm('Changing the schedule or dates can leave earlier linked payments pointing at due dates that no longer exist (they stay in the log as history). Continue?')) return;
                let target = orig;
                if (isNew) { const arr = this[this.arrOf(k)]; target = { id: this.newId(arr), ...item }; arr.unshift(target); if (k === 'c') this.cView.unshift(target.id); else if (k === 'e') this.eView.unshift(target.id); else { this.lView.ids.unshift(target.id); this.lView.total++; } }
                else Object.assign(orig, item);
                this.closeModal(); this.rev++;
                const saved = this.save([opRow(TABLE[k], target)]);
                if (thenPay && k === 'c') { if (saved) this.markAsPaid(target); return; }   // the edit is saved even if there is nothing to pay
                if (saved) this.showToast(isNew ? 'Added.' : 'Changes saved.');
            },
            // Adds the Expense Log row that settles one due date; returns it (or null if that date is already paid).
            payOccurrence(c, date) {
                if (C.buildPaidIndex(this.expenseLogs).has(C.occKey(c.id, date))) return null;
                const log = { id: this.newId(this.expenseLogs), actualDate: this.today, commitmentDate: date, commitmentId: c.id, category: c.category || 'General', item: c.name || 'Payment', amount: C.toMoney(c.amount), currency: c.currency || 'AED', method: c.method || '', notes: 'Payment for due date ' + date };
                this.expenseLogs.unshift(log);
                this.lView.ids.unshift(log.id); this.lView.total++;
                return log;
            },
            // Pays the next due date of `c` and returns the write operations (pausing ends if the paused month's date is paid).
            payOps(c) {
                const target = C.payTarget(c, C.buildPaidIndex(this.expenseLogs), this.today, C.buildSkipIndex(this.skips));
                if (!target || C.isArchived(c) || this.st(c).status === 'Completed') return null;
                const log = this.payOccurrence(c, target); if (!log) return null;
                const ops = [opRow('expense_logs', log)];
                if (this.isPausedNow(c) && C.monthKey(target) === c.pausedMonth) { c.pausedMonth = ''; ops.push(opFlags(c)); }
                return { target, ops, resumed: ops.length > 1 };
            },
            markAsPaid(c) {
                if (c._draft) { this.showToast('Save the row first (Save row), then mark it paid.', 'info'); return; }
                if (C.isArchived(c)) { this.showToast(`Restore "${this.nm(c.name)}" from the archive first.`, 'info'); return; }
                const e = this.errList('c', c);
                if (e.length) { this.showToast(`Fix "${this.nm(c.name || 'this item')}" first: ${e.join(', ')}`, 'error'); return; }
                const r = this.payOps(c);
                if (!r) { this.showToast(`"${this.nm(c.name)}" has nothing left to pay.`, 'info'); return; }
                this.rev++;
                if (this.save(r.ops)) this.showToast(`Logged "${this.nm(c.name)}" for due date ${C.fmtDate(r.target)}.` + (r.resumed ? ' It is no longer paused.' : ''));
            },
            // The payment "Mark pending" / undo removes: the most recently LOGGED payment (latest actual date, then newest row).
            // When the row shows Paid, this month's payment is preferred so the month really becomes pending again.
            undoLogFor(c) {
                const mk = this.thisMonthKey;
                let logs = this.expenseLogs.filter(l => !l._draft && Number(l.commitmentId) === Number(c.id));
                if (this.st(c).status === 'Paid') { const cur = logs.filter(l => String(l.commitmentDate || '').slice(0, 7) === mk); if (cur.length) logs = cur; }
                logs.sort((a, b) => String(b.actualDate || '').localeCompare(String(a.actualDate || '')) || Number(b.id) - Number(a.id));
                return logs[0] || null;
            },
            undoPayments(list) {
                const pairs = list.map(c => [c, this.undoLogFor(c)]).filter(p => p[1]);
                if (!pairs.length) { this.showToast('No linked payment to undo.', 'info'); return; }
                const [c0, l0] = pairs[0];
                const msg = pairs.length === 1 ? `Mark "${this.nm(c0.name)}" as pending again?\nThis removes the payment of ${this.money(l0.amount, l0.currency)} for due date ${C.fmtDate(l0.commitmentDate)} from the Expense Log.`
                    : `Mark ${pairs.length} commitments as pending again?\nThis removes their latest payment from the Expense Log.`;
                if (!confirm(msg)) return;
                const ids = new Set(pairs.map(p => p[1].id));
                this.expenseLogs = this.expenseLogs.filter(x => !ids.has(x.id)); this.lView.ids = this.lView.ids.filter(i => !ids.has(i)); this.lView.total = Math.max(0, this.lView.total - ids.size); this.rev++;
                if (this.save([...ids].map(id => opDel('expense_logs', id)))) this.showToast(pairs.length === 1 ? `"${this.nm(c0.name)}" is pending again: due date ${C.fmtDate(l0.commitmentDate)} is unpaid.` : `${pairs.length} commitments are pending again.`, 'info');
            },
            markAsPending(c) { this.undoPayments([c]); },
            markSelectedAsPending() { this.undoPayments(this.selectedItems.filter(c => this.payState(c).kind === 'undo')); },
            resumeSelected() {
                const items = this.selectedItems.filter(c => this.isPausedNow(c)); if (!items.length) return;
                items.forEach(c => { c.pausedMonth = ''; }); this.rev++;
                if (this.save(items.map(opFlags))) this.showToast(`Resumed ${items.length} commitment(s): they count in ${this.thisMonthLabel}'s totals again.`);
            },
            editSelected() { const one = this.sel.one; if (one) this.openModal('c', one); },
            deleteSelected() {
                const items = this.selectedItems; if (!items.length) return;
                if (items.length === 1) { this.deleteRow('c', items[0]); return; }
                if (!confirm(`Delete ${items.length} commitments?\nTheir payment history in the Expense Log is kept (unlinked).`)) return;
                const ids = new Set(items.map(c => Number(c.id))), ops = [];
                this.expenseLogs.forEach(l => { if (ids.has(Number(l.commitmentId))) l.commitmentId = ''; });
                ids.forEach(id => { ops.push(opDel('commitments', id)); ops.push(['UPDATE expense_logs SET commitmentId = NULL WHERE commitmentId = ?', [id]]); ops.push(['DELETE FROM skips WHERE commitmentId = ?', [id]]); });
                this.skips = this.skips.filter(x => !ids.has(Number(x.commitmentId)));
                this.commitments = this.commitments.filter(c => !ids.has(Number(c.id))); this.selectedRowIds = []; this.rev++;
                if (this.save(ops)) { this.refreshView(); this.showToast(`Deleted ${ids.size} commitments.`); }
            },
            markSelectedAsPaid() {
                let n = 0, skipped = 0; const ops = [];
                this.selectedItems.forEach(c => {
                    if (this.errList('c', c).length) { skipped++; return; }
                    const r = this.payOps(c); if (r) { n++; ops.push(...r.ops); }
                });
                this.rev++;                                  // selection is kept: the bar now offers "Mark pending" for these rows
                if (!n) { this.showToast(skipped ? 'Selected items have invalid fields. Fix the red fields first.' : 'Nothing to pay in the selection.', skipped ? 'error' : 'info'); return; }
                if (this.save(ops)) this.showToast(`Logged ${n} payment(s).` + (skipped ? ` ${skipped} skipped (invalid).` : ''));
            },
            /* ----- "not required this time": settles ONE due date without a payment (nothing is logged, nothing is overdue) ----- */
            skipOps(c, date) {
                if (!date || this.stInfo.paid.has(C.occKey(c.id, date)) || this.skips.some(k => Number(k.commitmentId) === Number(c.id) && k.commitmentDate === date)) return null;
                this.skips.push({ commitmentId: Number(c.id), commitmentDate: date });
                const ops = [[SKIP_INS, [Number(c.id), date]]];
                if (this.isPausedNow(c) && C.monthKey(date) === c.pausedMonth) { c.pausedMonth = ''; ops.push(opFlags(c)); }
                return ops;
            },
            unskipOps(c, date) {
                const n = this.skips.length;
                this.skips = this.skips.filter(k => !(Number(k.commitmentId) === Number(c.id) && k.commitmentDate === date));
                return this.skips.length < n ? [['DELETE FROM skips WHERE commitmentId = ? AND commitmentDate = ?', [Number(c.id), date]]] : null;
            },
            // The skip that "Undo" removes for a commitment: this month's if there is one, else the most recent one.
            lastSkip(c) {
                const mine = this.skips.filter(k => Number(k.commitmentId) === Number(c.id)).map(k => k.commitmentDate).sort();
                return mine.filter(d => C.monthKey(d) === this.thisMonthKey).pop() || mine.pop() || '';
            },
            skipList(list) {          // [commitment, due date] pairs
                const ops = [], done = [];
                list.forEach(([c, date]) => { if (c._draft || C.isArchived(c)) return; const o = this.skipOps(c, date); if (o) { ops.push(...o); done.push([c, date]); } });
                this.rev++;
                if (!done.length) { this.showToast('Nothing to mark as not required.', 'info'); return false; }
                if (!this.save(ops)) return false;
                this.showToast(done.length === 1 ? `"${this.nm(done[0][0].name)}" is not required for ${C.fmtDate(done[0][1])}. Nothing was logged; undo it any time.` : `${done.length} due dates marked as not required.`, 'info');
                return true;
            },
            unskipList(list) {
                const ops = [];
                list.forEach(([c, date]) => { const o = date && this.unskipOps(c, date); if (o) ops.push(...o); });
                this.rev++;
                if (!ops.length) { this.showToast('Nothing to undo.', 'info'); return false; }
                if (this.save(ops)) this.showToast(ops.length === 1 ? 'That due date is required again.' : `${ops.length} due dates are required again.`, 'info');
                return true;
            },
            skipSelected() { this.skipList(this.selectedItems.filter(c => this.payState(c).kind === 'pay').map(c => [c, this.payState(c).date])); },
            unskipSelected() { const one = this.sel.one, list = this.selectedItems.filter(c => this.payState(c).kind === 'unskip' || c === one); this.unskipList(list.map(c => [c, this.lastSkip(c)])); },

            /* ----- dashboard "Due dates" card: the same actions for one due date, or for every ticked row ----- */
            dueActs(o) {              // which buttons a due-date row offers
                const live = !C.isArchived(o.c);
                return { pay: live && !o.paid && !o.skipped, skip: live && !o.paid && !o.skipped, unskip: o.skipped, unpay: o.paid && !!o.log,
                    pause: live && !o.paid && !o.skipped && !o.paused && o.month === this.thisMonthKey, resume: o.paused, archive: live };
            },
            get dueSelRows() { return this.dueRows.filter(o => this.dueIsSel(o)); },
            get dueSelActs() {
                const r = this.dueSelRows.map(o => this.dueActs(o)), n = k => r.filter(a => a[k]).length;
                return { n: r.length, pay: n('pay'), skip: n('skip'), unskip: n('unskip'), pause: n('pause'), resume: n('resume') };
            },
            dueDo(act, rows) {
                rows = (rows || []).filter(o => this.dueActs(o)[act]);
                if (!rows.length) { this.showToast('Nothing to do for that selection.', 'info'); return; }
                const names = rows.length === 1 ? `"${this.nm(rows[0].c.name)}"` : `${rows.length} due dates`;
                if (act === 'pay') {
                    const ops = []; let n = 0, bad = 0;
                    rows.forEach(o => {
                        if (this.errList('c', o.c).length) { bad++; return; }
                        const log = this.payOccurrence(o.c, o.date); if (!log) return;
                        n++; ops.push(opRow('expense_logs', log));
                        if (this.isPausedNow(o.c) && o.month === o.c.pausedMonth) { o.c.pausedMonth = ''; ops.push(opFlags(o.c)); }
                    });
                    this.rev++;
                    if (!n) { this.showToast(bad ? 'Fix the invalid commitment first (Pay tab).' : 'Nothing to pay.', bad ? 'error' : 'info'); return; }
                    if (this.save(ops)) { this.runLogQuery(); this.showToast(n === 1 ? `Logged ${names} for due date ${C.fmtDate(rows[0].date)}.` : `Logged ${n} payment(s).` + (bad ? ` ${bad} skipped (invalid).` : '')); }
                } else if (act === 'unpay') {
                    if (!confirm(`Mark ${names} as pending again?\nThis removes the linked payment(s) from the Expense Log.`)) return;
                    const ids = new Set(rows.map(o => o.log.id));
                    this.expenseLogs = this.expenseLogs.filter(x => !ids.has(x.id)); this.lSel = this.lSel.filter(i => !ids.has(i)); this.rev++;
                    if (this.save([...ids].map(id => opDel('expense_logs', id)))) { this.runLogQuery(); this.showToast(`${names} ${rows.length === 1 ? 'is' : 'are'} pending again.`, 'info'); }
                } else if (act === 'skip') this.skipList(rows.map(o => [o.c, o.date]));
                else if (act === 'unskip') this.unskipList(rows.map(o => [o.c, o.date]));
                else if (act === 'pause' || act === 'resume') {
                    const cs = [...new Set(rows.map(o => o.c))];
                    cs.forEach(c => { c.pausedMonth = act === 'pause' ? this.thisMonthKey : ''; }); this.rev++;
                    if (this.save(cs.map(opFlags))) this.showToast(act === 'pause' ? `Paused ${cs.length === 1 ? `"${this.nm(cs[0].name)}"` : cs.length + ' commitments'} for ${this.thisMonthLabel}. It comes back by itself next month.` : `Resumed ${cs.length} commitment(s).`, 'info');
                } else if (act === 'archive') {
                    const cs = [...new Set(rows.map(o => o.c))];
                    if (!confirm(`Archive ${cs.length === 1 ? `"${this.nm(cs[0].name)}"` : cs.length + ' commitments'}?\nArchived commitments are left out of every total. Restore them from Pay → Archived.`)) return;
                    cs.forEach(c => { c.archived = 1; c.pausedMonth = ''; }); this.rev++;
                    const gone = new Set(cs.map(c => Number(c.id))); this.selectedRowIds = this.selectedRowIds.filter(i => !gone.has(Number(i)));
                    if (this.save(cs.map(opFlags))) { this.refreshView(); this.showToast(`Archived ${cs.length} commitment(s).`); }
                }
                this.dueOpen = ''; this.dueSel = this.dueSel.filter(k => this.dueBase.some(o => this.dueKey(o) === k));
            },

            /* ----- pause (this month only) / archive ----- */
            togglePause(c) {
                if (c._draft) { this.showToast('Save the row first, then pause it.', 'info'); return; }
                if (this.isPausedNow(c)) {
                    c.pausedMonth = ''; this.rev++;
                    if (this.save([opFlags(c)])) this.showToast(`Resumed "${this.nm(c.name)}": it counts in ${this.thisMonthLabel}'s totals again.`);
                    return;
                }
                const due = this.unpaidThisMonth(c);
                if (!due.length) { this.showToast(`"${this.nm(c.name)}" has nothing left to pay in ${this.thisMonthLabel}, so there is nothing to pause.`, 'info'); return; }
                c.pausedMonth = this.thisMonthKey; this.rev++;
                if (this.save([opFlags(c)])) this.showToast(`Paused "${this.nm(c.name)}" for ${this.thisMonthLabel}: ${this.money(C.toMoney(c.amount) * due.length, c.currency)} left out of this month's dashboard. It comes back by itself next month.`, 'info');
            },
            pauseSelected() {
                const items = this.selectedItems.filter(c => !this.isPausedNow(c) && this.unpaidThisMonth(c).length);
                if (!items.length) { this.showToast(`Nothing in the selection is still to pay in ${this.thisMonthLabel}.`, 'info'); return; }
                items.forEach(c => { c.pausedMonth = this.thisMonthKey; });
                this.rev++;
                if (this.save(items.map(opFlags))) this.showToast(`Paused ${items.length} commitment(s) for ${this.thisMonthLabel}.`, 'info');
            },
            setArchived(c, on) {
                if (c._draft) return;
                c.archived = on ? 1 : 0; if (on) c.pausedMonth = '';
                this.selectedRowIds = this.selectedRowIds.filter(i => Number(i) !== Number(c.id)); this.rev++;
                if (this.save([opFlags(c)])) { this.refreshView(); this.showToast(on ? `Archived "${this.nm(c.name)}". It is left out of every total until you restore it (Pay → Archived).` : `Restored "${this.nm(c.name)}". It counts in the dashboard again.`); }
            },
            archiveSelected() {
                const items = this.selectedItems; if (!items.length) return;
                items.forEach(c => { c.archived = 1; c.pausedMonth = ''; });
                this.selectedRowIds = []; this.rev++;
                if (this.save(items.map(opFlags))) { this.refreshView(); this.showToast(`Archived ${items.length} commitment(s). Restore them from Pay → Archived.`); }
            },

            /* ============================== expense log: SQL-backed query ============================== */
            runLogQuery() {
                if (!db) return;
                this.flush();
                const size = Number(this.lPageSize) || 25, q = C.buildLogQuery(this.lf, this.ls, { size, offset: this.lPage * size });
                try {
                    const qdb = this.queryDb();
                    const total = C.queryAll(qdb, q.countSql, q.filterParams)[0].n;
                    if (total > 0 && this.lPage * size >= total) { this.lPage = Math.max(0, Math.ceil(total / size) - 1); return; }
                    const ids = C.queryAll(qdb, q.sql, q.params).map(r => r.id);
                    this.lView = { ids, total, totals: C.queryAll(qdb, q.totalsSql, q.filterParams) };
                    this.lStale = false; this.rev++;
                } catch (e) { console.error(e); this.showToast('Query failed: ' + e.message, 'error'); }
            },
            get lRows() {
                const m = new Map(this.expenseLogs.map(l => [l.id, l]));
                const drafts = this.expenseLogs.filter(l => l._draft).map(l => l.id);
                const rest = this.lView.ids.filter(id => !drafts.includes(id));
                return [...drafts.reverse(), ...rest].map(id => m.get(id)).filter(Boolean);
            },
            lIsSel(l) { return this.lSel.includes(Number(l.id)); },
            lToggle(l) { if (l._draft) return; const id = Number(l.id); this.lSel = this.lSel.includes(id) ? this.lSel.filter(x => x !== id) : [...this.lSel, id]; },
            get lPageSaved() { return this.lRows.filter(l => !l._draft); },
            get lAllSel() { const r = this.lPageSaved; return r.length > 0 && r.every(l => this.lIsSel(l)); },
            lToggleAll() { const ids = this.lPageSaved.map(l => Number(l.id)); this.lSel = this.lAllSel ? this.lSel.filter(i => !ids.includes(i)) : [...new Set([...this.lSel, ...ids])]; },
            get lSelItems() { const s = new Set(this.lSel); return this.expenseLogs.filter(l => !l._draft && s.has(Number(l.id))); },
            get lSelTotals() { return this.fmtMap(this.sumBy(this.lSelItems)).replace(/\n/g, ' + '); },
            deleteSelectedLogs() {
                const items = this.lSelItems; if (!items.length) return;
                if (!confirm(`Delete ${items.length} expense row(s)?` + (items.some(l => l.commitmentId) ? '\nLinked payments become unpaid again.' : ''))) return;
                const ids = new Set(items.map(l => l.id));
                this.expenseLogs = this.expenseLogs.filter(l => !ids.has(l.id)); this.lSel = []; this.rev++;
                if (this.save([...ids].map(id => opDel('expense_logs', id)))) { this.runLogQuery(); this.showToast(`Deleted ${ids.size} expense row(s).`); }
            },
            get lDrafts() { return this.expenseLogs.filter(l => l._draft).length; },
            lNo(i) { return i < this.lDrafts ? '•' : this.lPage * (Number(this.lPageSize) || 25) + (i - this.lDrafts) + 1; },
            get lPages() { return Math.max(1, Math.ceil(this.lView.total / (Number(this.lPageSize) || 25))); },
            get logOptions() {
                return this.memo('lo', '', () => {
                    const d = k => [...new Set(this.expenseLogs.map(l => l[k]).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)));
                    return { category: stable('lo_c', d('category')), method: stable('lo_m', d('method')), currency: stable('lo_u', d('currency')) };
                });
            },
            resetLogFilters() { this.lf = BLANK_LF(); this.ls = [{ col: 'actualDate', dir: 'desc' }, { col: 'amount', dir: 'desc' }, { col: '', dir: 'asc' }]; },
            get activeLogFilters() { const f = this.lf; return ['q', 'actualFrom', 'actualTo', 'commitFrom', 'commitTo', 'minAmt', 'maxAmt'].filter(k => f[k] !== '').length + ['category', 'currency', 'method'].filter(k => f[k] !== 'All').length + (f.link !== 'any' ? 1 : 0); },
            get activePayFilters() { const f = this.f; return (f.search.trim() ? 1 : 0) + ['frequency', 'currency', 'status'].filter(k => f[k] !== 'All').length + (this.payRangeOn ? 1 : 0); },
            // Pay filter "due between": a commitment matches when one of its real due dates (any frequency) falls in the range.
            get payRange() { const f = this.f, a = C.validISO(f.dueFrom) ? f.dueFrom : '', b = C.validISO(f.dueTo) ? f.dueTo : ''; return { from: a, to: b, bad: !!(a && b && b < a) }; },
            get payRangeOn() { const r = this.payRange; return !r.bad && !!(r.from || r.to); },
            rangeDue(c) { const r = this.payRange; return C.occurrencesOf(c, r.from || '1990-01-01', r.to || '2100-12-31'); },
            get payRangeInfo() {
                if (!this.payRangeOn) return null;
                const m = {}; let n = 0;
                this.cRows.forEach(c => { if (c._draft) return; const d = this.rangeDue(c).length; n += d; if (d) C.addTo(m, c.currency || 'AED', C.toMoney(c.amount) * d); });
                return { n, total: m };
            },
            setPayRange(kind) {        // quick presets
                const t = this.today, [y, m] = C.ymd(t), nx = C.addMonths(y, m, 1);
                const r = { month: [C.monthStart(y, m), C.monthEnd(y, m)], next: [C.monthStart(...nx), C.monthEnd(...nx)], rest: [t, C.monthEnd(y, m)], year: [C.iso(y, 1, 1), C.iso(y, 12, 31)], clear: ['', ''] }[kind];
                if (r) this.f = { ...this.f, dueFrom: r[0], dueTo: r[1] };
            },
            commitmentName(id) { const c = this.commitments.find(x => Number(x.id) === Number(id)); return c ? c.name : ''; },
            dueDatesOf(id) {       // due dates offered when linking a log to a commitment (around today)
                const c = this.commitments.find(x => Number(x.id) === Number(id)); if (!c) return [];
                return C.occurrencesOf(c, C.addDays(this.today, -400), C.addDays(this.today, 400));
            },

            /* ============================== events & tasks ============================== */
            evState(e) { return C.eventState(e, this.today); },
            evNext(e) { return C.nextEventDate(e, this.today); },
            evClass(e) { return { Overdue: 'bg-red-500/10 text-red-400', Done: 'bg-emerald-500/10 text-emerald-400', 'Due today': 'bg-amber-500/10 text-amber-400', Today: 'bg-amber-500/10 text-amber-400', Open: 'bg-sky-500/10 text-sky-300', Upcoming: 'bg-sky-500/10 text-sky-300', Past: 'bg-slate-500/20 text-slate-400', Ended: 'bg-slate-500/20 text-slate-400', Note: 'bg-purple-500/10 text-purple-300' }[this.evState(e)] || 'bg-slate-500/20 text-slate-300'; },
            evDone(e) { return C.eventDone(e, this.today); },
            evClosed(e) { return C.eventClosed(e, this.today); },
            evRepeat(e) { return C.repeatLabel(e); },
            notePreview(e, max = 140) { const t = String(e.notes || '').replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max) + '…' : t; },
            evSub(e) {            // second line of a card: date + how it repeats (a note shows the start of its text)
                if (e.kind === 'Note') return this.notePreview(e) || 'Empty note';
                const n = this.evNext(e) || e.eventDate, d = C.validISO(n) ? C.daysBetween(this.today, n) : null;
                const when = d === null ? '' : d === 0 ? 'today' : d === 1 ? 'tomorrow' : d > 1 ? `in ${d} days` : d === -1 ? 'yesterday' : `${-d} days ago`;
                return [C.fmtDate(n), when, e.repeatUnit !== 'None' ? C.repeatLabel(e).toLowerCase() : ''].filter(Boolean).join(' · ');
            },
            // Search (title + notes), kind, status, how it repeats, and a range for the date it is next about.
            evMatch(e) {
                const f = this.ef, t = this.today, q = f.q.trim().toLowerCase(), st = EV_STATUS[f.status];
                if (f.kind !== 'All' && e.kind !== f.kind) return false;
                if (['0', '1', '2'].includes(String(f.priority)) && C.priorityOf(e) !== Number(f.priority)) return false;
                if (!f.showDone && C.eventClosed(e, t)) return false;
                if (q && !((e.title || '') + '\n' + (e.notes || '')).toLowerCase().includes(q)) return false;
                if (st && !st.includes(C.eventState(e, t))) return false;
                if (f.repeat !== 'All' && (e.kind === 'Note' || (f.repeat === 'Any' ? e.repeatUnit === 'None' : e.repeatUnit !== f.repeat))) return false;
                if (C.validISO(f.from) || C.validISO(f.to)) { const n = C.nextEventDate(e, t); if (!n || (C.validISO(f.from) && n < f.from) || (C.validISO(f.to) && n > f.to)) return false; }
                return true;
            },
            get activeEvFilters() { const f = this.ef; return (f.q.trim() ? 1 : 0) + ['kind', 'status', 'repeat', 'priority'].filter(k => f[k] !== undefined && f[k] !== 'All').length + (f.from || f.to ? 1 : 0) + (f.showDone ? 0 : 1); },
            resetEvFilters() { this.ef = BLANK_EF(); },
            /* Order: what still needs attention first, and inside that red, then yellow, then normal.
             *   1. open events / tasks and all notes - by priority, then dated rows by date, then notes by title
             *   2. closed rows (done / ended / past) - same order                                              */
            sortedEventIds() {
                const t = this.today, closed = e => (C.eventClosed(e, t) ? 1 : 0), note = e => (e.kind === 'Note' ? 1 : 0);
                return this.events.filter(e => !e._draft && this.evMatch(e))
                    .sort((a, b) => (closed(a) - closed(b)) || (C.priorityOf(b) - C.priorityOf(a)) || (note(a) - note(b)) || ((C.nextEventDate(a, t) || '9999').localeCompare(C.nextEventDate(b, t) || '9999')) || (a.title || '').localeCompare(b.title || '')).map(e => e.id);
            },
            refreshEvents() { this.rev++; const drafts = this.events.filter(e => e._draft).map(e => e.id).reverse(); this.eView = [...drafts, ...this.sortedEventIds()]; },
            get eRows() { const m = new Map(this.events.map(e => [e.id, e])); return this.eView.map(id => m.get(id)).filter(Boolean); },
            get evCounts() { const m = { Event: 0, Task: 0, Note: 0 }; this.events.forEach(e => { if (!e._draft && m[e.kind] !== undefined) m[e.kind]++; }); return m; },
            // Ticking a task marks its CURRENT date as done. A repeating task opens again by itself on its next date.
            toggleDone(e) {
                if (e._draft) { this.showToast('Save the row first, then tick it off.', 'info'); return; }
                const was = this.evDone(e), d = C.eventDates(e, this.today);
                e.doneDate = was ? '' : (d.cur || this.today); this.rev++;
                if (!this.save([['UPDATE events SET doneDate = ? WHERE id = ?', [e.doneDate || null, Number(e.id)]]])) return;
                this.showToast(was ? 'Task re-opened.' : (e.repeatUnit !== 'None' && d.next ? `Done. It comes back on ${C.fmtDate(d.next)}.` : 'Task marked done.'), 'info');
            },
            /* ----- priority colour: normal -> yellow -> red -> normal with one tap (saved straight away) ----- */
            prio(e) { return C.priorityOf(e); },
            prioName(e) { return C.PRIORITIES[C.priorityOf(e)]; },
            // Fixed colours (not theme colours), so yellow and red look the same in the light and the dark theme.
            prioDot(e) { return C.priorityOf(e) ? '' : 'bg-slate-700 text-slate-300'; },                                                              // the tappable chip
            prioDotStyle(e) { return ['', 'background:#facc15;color:#1e293b', 'background:#ef4444;color:#ffffff'][C.priorityOf(e)]; },
            prioEdgeStyle(e) { return ['', 'border-left:4px solid #facc15', 'border-left:4px solid #ef4444'][C.priorityOf(e)]; },                     // left edge of a card
            prioRowStyle(e) { return ['', 'background:rgba(250,204,21,.13)', 'background:rgba(239,68,68,.10)'][C.priorityOf(e)]; },                    // tint of a table row
            setPriority(e, p) {
                p = C.priorityOf({ priority: p }); if (p === C.priorityOf(e)) return;
                e.priority = p; this.rev++;
                if (e._draft) return;                                     // a new row is saved with "Save row"
                if (this.save([['UPDATE events SET priority = ? WHERE id = ?', [p, Number(e.id)]]])) this.refreshEvents();
            },
            cyclePriority(e) { this.setPriority(e, (C.priorityOf(e) + 1) % 3); },
            onRepeatChange(e) { if (e.repeatUnit === 'None') { e.repeatEvery = 1; e.endDate = ''; } else if (!(C.toInt(e.repeatEvery) >= 1)) e.repeatEvery = 1; this.rev++; },
            // A note has no date or repeat; turning a note back into an event / task gives it today's date to start from.
            onKindChange(e) { if (e.kind === 'Note') { e.eventDate = ''; e.repeatUnit = 'None'; e.repeatEvery = 1; e.endDate = ''; e.doneDate = ''; } else if (!C.validISO(e.eventDate)) e.eventDate = this.today; this.rev++; },
            /* Reminders for the dashboard: open tasks and coming events. overdue = tasks whose date has passed,
             * today = due / happening today, soon = the next 45 days. Done, ended and past items and notes are left out. */
            get reminders() {
                return this.memo('rem', '', () => {
                    const t = this.today, out = { overdue: [], today: [], soon: [] };
                    this.events.forEach(e => {
                        if (e._draft || e.kind === 'Note' || C.eventClosed(e, t)) return;
                        const n = C.nextEventDate(e, t); if (!n) return;
                        const days = C.daysBetween(t, n), r = { id: e.id, title: e.title || 'Untitled', kind: e.kind, date: n, days, p: C.priorityOf(e), repeat: e.repeatUnit !== 'None' ? C.repeatLabel(e).toLowerCase() : '', e };
                        if (days < 0) out.overdue.push(r); else if (days === 0) out.today.push(r); else if (days <= 45) out.soon.push(r);
                    });
                    const by = (a, b) => b.p - a.p || a.days - b.days || a.title.localeCompare(b.title);          // red and yellow first
                    out.overdue.sort(by); out.today.sort(by); out.soon.sort(by);
                    return { ...out, now: [...out.overdue, ...out.today].sort(by), n: out.overdue.length + out.today.length };
                });
            },
            remWhen(r) { return r.days < 0 ? Math.abs(r.days) + (r.days === -1 ? ' day' : ' days') + ' overdue' : r.days === 0 ? 'Today' : r.days === 1 ? 'Tomorrow' : 'in ' + r.days + ' days'; },

            /* ----- bulk import of events / tasks / notes from a CSV file (rows are ADDED; nothing is replaced) ----- */
            evKey(r) { return [r.kind, String(r.title).trim().toLowerCase(), r.eventDate || '', r.repeatUnit, r.repeatEvery, r.endDate || '', r.kind === 'Note' ? String(r.notes || '').trim() : ''].join('|'); },
            async importEventsCSV(event) {
                const input = event.target, file = input.files && input.files[0];
                if (!file) return;
                try {
                    if (file.size > 2 * 1024 * 1024) { this.showToast('That file is too large (max 2 MB).', 'error'); return; }
                    const res = C.eventsFromCSV(await file.text());
                    const seen = new Set(this.events.filter(e => !e._draft).map(e => this.evKey(e))), rows = []; let dupes = 0;
                    res.rows.forEach(r => { const k = this.evKey(r); if (seen.has(k)) dupes++; else { seen.add(k); rows.push(r); } });
                    this.evImport = { show: true, name: String(file.name || 'file.csv').slice(0, 80), rows: rows.slice(0, 2000), skipped: res.skipped, dupes, over: Math.max(0, rows.length - 2000) };
                } catch (e) { console.error(e); this.showToast('Could not read that file: ' + (e.message || e), 'error'); }
                finally { input.value = ''; }
            },
            confirmEvImport() {
                const rows = this.evImport.rows; this.evImport.show = false;
                if (!rows.length) return;
                let id = this.newId(this.events);
                const added = rows.map(r => ({ id: id++, ...r }));
                this.events.push(...added); this.rev++;
                if (this.save(added.map(r => opRow('events', r)))) { this.ef = BLANK_EF(); this.refreshEvents(); this.showToast(`Imported ${added.length} row(s).`); }
            },
            eventsTemplateCSV() {
                const t = this.today;
                csvSave([C.EVENT_CSV_COLUMNS, ['Mom birthday', 'Event', '1968-11-24', 'Year', 1, '', 'Yellow', ''], ['Learn Spanish 20 min', 'Task', t, 'Day', 1, C.addDays(t, 90), 'Normal', 'Lesson, then ten new words'],
                    ['Call parents', 'Task', t, 'Week', 2, '', '', ''], ['Renew passport', 'Task', C.addDays(t, 30), 'None', '', '', 'Red', 'Photos needed'], ['Shopping list', 'Note', '', '', '', '', '', 'Milk\nEggs']], 'tracker_events_template.csv');
            },

            /* ----- CSV of what a tab is showing (its filters and sort applied). Real values, even while the mask is on. ----- */
            exportEventsCSV() {
                const rows = this.eRows.filter(e => !e._draft); if (!rows.length) { this.showToast('Nothing to export with these filters.', 'info'); return; }
                csvSave([[...C.EVENT_CSV_COLUMNS, 'Next date', 'Status', 'Done on'], ...rows.map(e => [e.title, e.kind, e.eventDate, e.kind === 'Note' ? '' : e.repeatUnit, e.repeatUnit !== 'None' ? e.repeatEvery : '', e.endDate, C.PRIORITIES[C.priorityOf(e)], e.notes, this.evNext(e), this.evState(e), e.doneDate])], 'tracker_events_' + stamp() + '.csv');
                this.showToast(`Exported ${rows.length} row(s).`);
            },
            exportPayCSV() {
                const rows = this.cRows.filter(c => !c._draft); if (!rows.length) { this.showToast('Nothing to export with these filters.', 'info'); return; }
                csvSave([['Name', 'Category', 'Amount', 'Currency', 'Repeats', 'Due', 'Start date', 'End date', 'Status', 'Next due date', 'Paid due dates', 'Method', 'Notes', 'Archived'],
                    ...rows.map(c => { const st = this.st(c); return [c.name, c.category, c.amount, c.currency, C.frequencyLabel(c), this.scheduleText(c), c.startDate, c.endDate, st.status, st.next, st.paidCount, c.method, c.notes, C.isArchived(c) ? 'yes' : '']; })], 'tracker_pay_' + stamp() + '.csv');
                this.showToast(`Exported ${rows.length} commitment(s).`);
            },
            exportLogCSV() {              // every row that matches the filters, not only the page on screen
                if (!db) return;
                this.flush();
                let ids = [];
                try { const q = C.buildLogQuery(this.lf, this.ls, { size: 1, offset: 0 }); ids = C.queryAll(this.queryDb(), q.sql, [...q.filterParams, 1000000, 0]).map(r => r.id); }
                catch (e) { console.error(e); this.showToast('Export failed: ' + e.message, 'error'); return; }
                const m = new Map(this.expenseLogs.map(l => [l.id, l])), rows = ids.map(id => m.get(id)).filter(l => l && !l._draft);
                if (!rows.length) { this.showToast('Nothing to export with these filters.', 'info'); return; }
                csvSave([['Actual date', 'Description', 'Category', 'Amount', 'Currency', 'Method', 'Linked commitment', 'Commitment date', 'Notes'],
                    ...rows.map(l => [l.actualDate, l.item, l.category, l.amount, l.currency, l.method, this.commitmentName(l.commitmentId), l.commitmentDate, l.notes])], 'tracker_expenses_' + stamp() + '.csv');
                this.showToast(`Exported ${rows.length} expense row(s).`);
            },
            exportDashboardCSV() {        // totals of the window, the due dates as filtered on screen, and the reminders
                const an = this.an, curs = [...new Set([an.required, an.paid, an.outstanding, an.overdue, an.actual].flatMap(o => Object.keys(o)))].sort(), v = (o, c) => (o[c] === undefined ? 0 : o[c]);
                const rows = [['Dashboard', this.win.label], ['Exported on', this.today], [],
                    ['Totals', 'Planned to pay', 'Paid so far', 'Still to pay', 'Overdue', 'Spent (all expenses)'], ...curs.map(c => [c, v(an.required, c), v(an.paid, c), v(an.outstanding, c), v(an.overdue, c), v(an.actual, c)]), [],
                    ['Due dates', this.dueSpan.label + (this.dueFilter !== 'All' || this.activeDueFilters ? ' (filtered as on screen)' : '')],
                    ['Due date', 'Commitment', 'Category', 'Amount', 'Currency', 'Status', 'Paid on', 'Method'],
                    ...this.dueRows.map(o => [o.date, o.c.name, o.c.category, o.amount, o.currency, this.dueState(o), o.paid && o.log ? o.log.actualDate : '', o.c.method]), [],
                    ['Events and tasks', 'overdue, today and the next 45 days'], ['Date', 'Title', 'Kind', 'When', 'Repeats', 'Priority'],
                    ...[...this.reminders.overdue, ...this.reminders.today, ...this.reminders.soon].map(r => [r.date, r.title, r.kind, this.remWhen(r), r.repeat, C.PRIORITIES[r.p]])];
                csvSave(rows, 'tracker_dashboard_' + stamp() + '.csv');
                this.showToast('Dashboard exported.');
            },

            /* ============================== dashboard analytics ============================== */
            get liveC() { return this.memo('lc', '', () => this.commitments.filter(c => !c._draft)); },
            get liveL() { return this.memo('ll', '', () => this.expenseLogs.filter(l => !l._draft)); },
            get win() { return this.memo('win', JSON.stringify(this.dash), () => C.makeWindow(this.dash, this.today)); },
            get prevWin() { return this.memo('pwin', JSON.stringify(this.dash), () => C.previousWindow(this.win)); },
            get an() { return this.memo('an', JSON.stringify(this.dash), () => C.analyze(this.liveC, this.liveL, this.win, this.today, this.stInfo.skips)); },
            // Every currency with obligations or spend in the window (or spend in the previous window). Amounts in different
            // currencies are never added up, so charts and rankings show one block per currency.
            get chartCurs() {
                return this.memo('ccur', JSON.stringify(this.dash), () => {
                    const s = new Set(), lo = this.prevWin.start, hi = this.win.end;
                    this.an.occ.forEach(o => s.add(o.currency));
                    this.barRows.forEach(m => Object.keys(m.required).concat(Object.keys(m.actual)).forEach(c => s.add(c)));
                    this.liveL.forEach(l => { if (C.validISO(l.actualDate) && l.actualDate >= lo && l.actualDate <= hi) s.add(l.currency || 'AED'); });
                    return stable('ccur', [...s].sort());
                });
            },
            cid(cur) { return String(cur).replace(/[^A-Za-z0-9]/g, '_'); },
            trendFor(cur) { return this.memo('tr_' + cur, JSON.stringify(this.dash), () => C.trend(this.liveL, this.win, this.prevWin, cur, this.today)); },
            get yearOptions() {
                const y = C.ymd(this.today)[0], d = this.dash, s = new Set(Array.from({ length: 10 }, (_, i) => y - 6 + i));
                [d.fromY, d.toY, d.year].forEach(v => { if (Number.isInteger(Number(v)) && v) s.add(Number(v)); });
                this.liveL.forEach(l => { if (C.validISO(l.actualDate)) s.add(+l.actualDate.slice(0, 4)); });
                return [...s].sort((a, b) => a - b);
            },
            stepWindow(dir) {
                const n = C.shiftSelection(this.win, dir); if (!n) { this.showToast('That is outside the supported date range.', 'info'); return; }
                if (n.mode === 'months' && n.fromY === n.toY && n.fromM === n.toM) {          // one month: keep the plain names when they fit
                    const [ty, tm] = C.ymd(this.today), off = (n.fromY * 12 + n.fromM) - (ty * 12 + tm), named = { 0: 'this', 1: 'next', '-1': 'last' }[off];
                    if (named) { this.dash = { ...this.dash, mode: named }; return; }
                }
                this.dash = { ...this.dash, ...n };
            },
            // Quick choices of the time window. "Custom" starts from whatever is showing now.
            winChips: [['this', 'This month'], ['next', 'Next month'], ['last', 'Last month'], ['last3', 'Last 3 months'], ['next3', 'Next 3 months'], ['year', 'This year'], ['months', 'Custom']],
            winMore: [['last6', 'Last 6 months'], ['next6', 'Next 6 months'], ['next12', 'Next 12 months'], ['ytd', 'Year to date'], ['rest', 'Rest of this year']],
            winIs(k) { const d = this.dash; return k === 'year' ? d.mode === 'year' && Number(d.year) === C.ymd(this.today)[0] : d.mode === k; },
            setWin(k) {
                const m = this.win.months, f = m[0], l = m[m.length - 1];
                if (k === 'year') this.dash = { ...this.dash, mode: 'year', year: C.ymd(this.today)[0] };
                else if (k === 'months') this.dash = { ...this.dash, mode: 'months', fromM: f.m, fromY: f.y, toM: l.m, toY: l.y };
                else if (k) this.dash = { ...this.dash, mode: k };
            },
            get winShort() {          // "Nov 2026", "Sep – Nov 2026", "2026"
                const m = this.win.months, f = m[0], l = m[m.length - 1];
                if (this.win.mode === 'year') return String(f.y);
                return m.length === 1 ? f.label : (f.y === l.y ? `${C.MONTH_NAMES[f.m - 1]} – ${l.label}` : `${f.label} – ${l.label}`);
            },
            resetWindow() { this.dash = C.sanitizeSelection({ mode: 'this' }, this.today); },
            get isThisMonth() { return this.dash.mode === 'this'; },

            // Overdue commitments (current state, independent of the selected window)
            get overdueList() { return this.memo('od', '', () => this.liveC.filter(c => this.st(c).status === 'Overdue').map(c => ({ c, s: this.st(c) }))); },
            // Fixed-term commitments (loans, EMIs, instalments): progress and what is left to pay
            get fixedTerm() {
                return this.memo('ft', '', () => {
                    const all = this.liveC.filter(c => !C.isArchived(c) && c.frequency !== 'One-Time' && C.validISO(c.endDate)).map(c => {
                        const s = this.st(c), left = Math.max(0, s.total - s.paidCount - s.skippedCount);      // skipped ("not required") dates are not left to pay
                        return { c, s, left, leftAmt: C.toMoney(left * c.amount), pct: s.total ? Math.round(((s.total - left) / s.total) * 100) : 0 };
                    }).filter(x => x.s.total > 0 && !x.s.invalid);
                    return { active: all.filter(x => x.left > 0).sort((a, b) => a.c.endDate.localeCompare(b.c.endDate)), done: all.filter(x => x.left === 0).length };
                });
            },
            get fixedLeft() { const m = {}; this.fixedTerm.active.forEach(x => C.addTo(m, x.c.currency || 'AED', x.leftAmt)); return m; },
            // "Where the money went / will go": spend and/or obligations per category or item for the selected window + currency.
            // "auto" picks Spent for past windows, Still to pay for future ones and Spent + still to pay for windows that include today.
            get bdEff() { return C.breakdownMode(this.bdMode, this.win, this.today); },
            get breakdowns() {
                return this.memo('bd', JSON.stringify(this.dash) + this.bdEff + this.bdGroup, () =>
                    this.chartCurs.map(cur => ({ cur, b: C.moneyBreakdown(this.an, this.liveL, this.win, cur, this.bdEff, this.bdGroup, 8) })).filter(x => x.b.rows.length));
            },
            get bdTitle() { return { actual: 'Where the money went', planned: 'Planned obligations', outstanding: 'Where the money will go', projected: 'Where the money goes' }[this.bdEff]; },
            get bdSub() {
                const by = this.bdGroup === 'item' ? 'item' : 'category';
                return { actual: `Expense Log spend by ${by}`, outstanding: `Unpaid due dates by ${by}`, planned: `All due dates by ${by}`, projected: `Spent + still to pay, by ${by}` }[this.bdEff];
            },
            bdTotalText(b, c) {
                if (b.mode === 'planned') return `${this.money(b.spent, c)} paid + ${this.money(b.due, c)} to pay`;
                if (b.mode === 'projected') return `${this.money(b.spent, c)} spent + ${this.money(b.due, c)} to pay = ${this.money(b.total, c)}`;
                return 'total ' + this.money(b.total, c);
            },
            get bdEmpty() { return { actual: 'Nothing logged in this window.', outstanding: 'Nothing left to pay in this window.', planned: 'No due dates in this window.', projected: 'No spend and nothing to pay in this window.' }[this.bdEff]; },
            // Opens the Expense Log filtered to the dashboard window (and to one category / item when a row is given)
            bdBar(r) {      // widths (%) of the spent / still-to-pay parts of a breakdown bar; the whole bar = the row's share
                const w = Math.max(2, r.share * 100), t = r.total || 1;
                return [r.a ? Math.max(1, (w * r.a) / t) : 0, r.o ? Math.max(1, (w * r.o) / t) : 0];
            },
            openInLog(row, cur) {
                const f = { ...BLANK_LF(), actualFrom: this.win.start, actualTo: this.win.end }, o = this.logOptions;
                if (cur && o.currency.includes(cur)) f.currency = cur;
                if (row && !row.folded) { if (this.bdGroup === 'category' && o.category.includes(row.cat)) f.category = row.cat; else if (this.bdGroup === 'item') f.q = row.cat; }
                this.lf = f; this.tab = 'log';
            },
            /* ---- "Due dates & still to pay": one list for the dashboard window OR a period from today, with status chips,
             *      filters (search / category / commitment / amount / overdue) and totals of what is shown and of the ticked rows. */
            // A payment belongs to the DUE DATE it settles, whenever the money left. This says when that was, and flags
            // payments made in another month than the due date (a yearly bill paid weeks early, for example).
            paidNote(o) {
                const a = o.paid && o.log ? o.log.actualDate : '';
                if (!C.validISO(a)) return '';
                return ' · paid ' + this.shortDate(a) + (C.monthKey(a) < o.month ? ' (early)' : C.monthKey(a) > o.month ? ' (late)' : '');
            },
            // Of what is paid in this window, how much left the account outside it (shown under "Paid so far").
            get paidOutside() {
                return this.memo('po', JSON.stringify(this.dash), () => {
                    const m = {}; let n = 0;
                    this.an.occ.forEach(o => { const a = o.paid && o.log ? o.log.actualDate : ''; if (C.validISO(a) && (a < this.win.start || a > this.win.end)) { C.addTo(m, o.currency, o.amount); n++; } });
                    return { n, total: m };
                });
            },
            dueState(o) { return o.skipped ? 'Skipped' : o.paused ? 'Paused' : o.paid ? 'Paid' : o.overdue ? 'Overdue' : 'Pending'; },
            get dueSpan() {
                const t = this.today, r = this.dueRange;
                if (r === 'window') return { start: this.win.start, end: this.win.end, label: this.win.label };
                const end = r === 'month' ? C.monthEnd(...C.ymd(t).slice(0, 2)) : C.addDays(t, Number(r.slice(1)) || 30);
                return { start: t, end, label: (r === 'month' ? 'Today → end of this month' : 'Next ' + r.slice(1) + ' days') + ` (${C.fmtDate(t)} – ${C.fmtDate(end)})` };
            },
            get dueBase() {
                return this.memo('db', JSON.stringify(this.dash) + this.dueRange + this.dueF.overdue, () => {
                    const t = this.today, sp = this.dueSpan, byDate = (a, b) => a.date.localeCompare(b.date) || String(a.c.name).localeCompare(String(b.c.name));
                    if (this.dueRange === 'window') return (this.an.pausedOcc.length || this.an.skippedOcc.length) ? [...this.an.occ, ...this.an.pausedOcc, ...this.an.skippedOcc].sort(byDate) : this.an.occ;
                    // from today; optionally also every unpaid date before today (overdue money is still to pay)
                    const a = C.analyze(this.liveC, this.liveL, { start: this.dueF.overdue ? '1990-01-01' : t, end: sp.end, months: [] }, t, this.stInfo.skips);
                    return [...a.occ, ...a.pausedOcc, ...a.skippedOcc].filter(o => o.date >= t || (this.dueF.overdue && !o.paid && !o.skipped)).sort(byDate);
                });
            },
            dueMatch(o) {      // every filter except the status chip
                const f = this.dueF, q = f.q.trim().toLowerCase(), min = parseAmt(f.min), max = parseAmt(f.max);
                return (!q || [o.c.name, o.c.category, o.c.notes].join(' ').toLowerCase().includes(q)) && (f.cat === 'All' || (o.c.category || '') === f.cat) &&
                    (f.cid === 'All' || Number(o.id) === Number(f.cid)) && (!f.curs.length || f.curs.includes(o.currency)) && (typeof min !== 'number' || o.amount >= min) && (typeof max !== 'number' || o.amount <= max);
            },
            statusIs(o, k) { const st = this.dueState(o); return k === 'All' || st === k || (k === 'Unpaid' && (st === 'Overdue' || st === 'Pending')); },
            get dueSig() { return JSON.stringify([this.dash, this.dueRange, this.dueF]); },
            get dueMatched() { return this.memo('dm', this.dueSig, () => this.dueBase.filter(o => this.dueMatch(o))); },
            get dueCounts() { return this.memo('dc', this.dueSig, () => Object.fromEntries(DUE_STATUS.map(k => [k, this.dueMatched.filter(o => this.statusIs(o, k)).length]))); },
            get dueKeys() { return stable('dk', DUE_STATUS.filter(k => (k !== 'Paused' && k !== 'Skipped') || this.dueCounts[k])); },
            get dueRows() { return this.memo('dr', this.dueSig + this.dueFilter, () => this.dueMatched.filter(o => this.statusIs(o, this.dueFilter))); },
            get dueAll() { return this.dueBase; },
            get dueOptions() {
                return this.memo('do', JSON.stringify(this.dash) + this.dueRange + this.dueF.overdue, () => {
                    const cats = new Set(), cms = new Map(), curs = new Set();
                    this.dueBase.forEach(o => { cats.add(o.c.category || ''); cms.set(o.id, o.c.name || 'Unnamed'); curs.add(o.currency); });
                    return { cats: stable('doc', [...cats].sort()), commitments: stable('docm', [...cms].sort((a, b) => a[1].localeCompare(b[1]))), curs: stable('docu', [...curs].sort()) };
                });
            },
            get activeDueFilters() { const f = this.dueF; return (f.q.trim() ? 1 : 0) + (f.cat !== 'All') + (f.cid !== 'All') + (f.min !== '') + (f.max !== '') + (f.overdue ? 1 : 0) + (f.curs.length ? 1 : 0); },
            dueToggleCur(c) {      // multi-select; selecting every currency (or none) means "all"
                const cur = this.dueF.curs, next = cur.includes(c) ? cur.filter(x => x !== c) : [...cur, c];
                this.dueF = { ...this.dueF, curs: next.length === this.dueOptions.curs.length ? [] : next };
            },
            resetDueFilters() { this.dueF = BLANK_DUEF(); },
            dueKey(o) { return o.id + '|' + o.date; },
            dueIsSel(o) { return this.dueSel.includes(this.dueKey(o)); },
            dueToggle(o) { const k = this.dueKey(o); this.dueSel = this.dueSel.includes(k) ? this.dueSel.filter(x => x !== k) : [...this.dueSel, k]; },
            get dueAllSel() { const r = this.dueRows.slice(0, 150); return r.length > 0 && r.every(o => this.dueIsSel(o)); },
            dueToggleAll() { const keys = this.dueRows.slice(0, 150).map(o => this.dueKey(o)); this.dueSel = this.dueAllSel ? this.dueSel.filter(k => !keys.includes(k)) : [...new Set([...this.dueSel, ...keys])]; },
            // "shown" leaves paused rows out (like the rest of the dashboard); the TICKED total counts every ticked row,
            // paused ones included - untick a row to leave it out.
            get dueTotals() {
                const shown = this.dueRows.filter(o => !o.paused && !o.skipped), sel = this.dueRows.filter(o => this.dueIsSel(o)), pz = this.dueRows.filter(o => o.paused), sk = this.dueRows.filter(o => o.skipped);
                return { shown: this.sumBy(shown), shownN: shown.length, sel: this.sumBy(sel), selN: sel.length, selPaused: sel.filter(o => o.paused).length, paused: this.sumBy(pz), pausedN: pz.length, skippedN: sk.length };
            },
            reviewPaused() { this.tab = 'pay'; this.setPayView('active'); this.f = { ...this.f, status: 'Paused' }; },
            get paidPct() { return this.an.occ.length ? Math.round((this.an.paidCount / this.an.occ.length) * 100) : 0; },
            /* "Planned vs spent" bars. One month alone says little, so a one-month window shows that month with the five
             * before it; longer windows show their own months. */
            get barRows() {
                return this.memo('bars', JSON.stringify(this.dash), () => {
                    if (this.win.months.length > 1) return this.an.perMonth;
                    const m = this.win.months[0], [fy, fm] = C.addMonths(m.y, m.m, -5);
                    const w = C.makeWindow({ mode: 'months', fromY: fy, fromM: fm, toY: m.y, toM: m.m }, this.today);
                    return C.analyze(this.liveC, this.liveL, w, this.today, this.stInfo.skips).perMonth;
                });
            },
            get barNote() { return this.win.months.length > 1 ? 'Each month of ' + this.winShort : 'The 6 months up to ' + this.win.months[0].label; },
            // One plain sentence for the spending chart of a currency.
            trendText(cur) {
                const t = this.trendFor(cur), up = (a, b) => b ? ` (${a >= b ? '▲' : '▼'} ${Math.abs(((a - b) / b) * 100).toFixed(0)}%)` : '';
                if (this.win.months.length === 1) {
                    let i = t.current.length - 1; while (i >= 0 && t.current[i] === null) i--;          // last day drawn (today, or the month's last day)
                    if (i < 0) return 'Nothing to compare yet.';
                    let j = Math.min(i, t.previous.length - 1); while (j >= 0 && t.previous[j] === null) j--;
                    const a = t.current[i], b = j >= 0 ? t.previous[j] : 0, running = this.win.end >= this.today && this.win.start <= this.today;
                    return `${this.money(a, cur)} spent${running ? ' so far' : ''} · ${b ? this.money(b, cur) : 'nothing'} ${running ? 'by the same day in' : 'in'} ${this.prevWin.label}${up(a, b)}`;
                }
                return `${this.money(t.curTotal, cur)} in this period · ${this.money(t.prevTotal, cur)} in ${this.prevWin.label}${up(t.curTotal, t.prevTotal)}`;
            },
            hasBarFor(cur) { return this.barRows.some(m => (m.required[cur] || 0) > 0 || (m.actual[cur] || 0) > 0); },
            hasTrendFor(cur) { const t = this.trendFor(cur); return t.curTotal > 0 || t.prevTotal > 0; },
            sumBy(items) { const m = {}; items.forEach(i => C.addTo(m, i.currency || 'AED', Number(i.amount) || 0)); return m; },
            fmtMap(map, signed = false) {
                const e = Object.entries(map || {}); if (!e.length) return '—';
                return e.map(([c, v]) => (signed && v > 0.005 ? '+' : '') + this.money(v, c)).join('\n');
            },
            spendDeltaFor(cur) {
                const t = this.trendFor(cur);
                if (t.pct === null) return t.curTotal ? 'no previous spend' : '';
                return `${t.pct >= 0 ? '▲' : '▼'} ${Math.abs(t.pct).toFixed(1)}%`;
            },
            get spendDelta() {      // KPI line: change per currency vs the previous window
                const parts = this.chartCurs.map(c => [c, this.spendDeltaFor(c)]).filter(x => x[1]);
                return parts.length ? parts.map(([c, d]) => (this.chartCurs.length > 1 ? c + ' ' : '') + d).join(' · ') + ' vs ' + this.prevWin.label : '';
            },

            /* ---- charts (Chart.js). Colour = meaning: blue obligations, orange actual spend, grey previous period ---- */
            get chartKey() {
                if (this.tab !== 'dashboard' || this.loading) return '';
                return JSON.stringify([this.win.label, this.chartCurs.map(c => [c, this.barRows.map(m => [m.required[c] || 0, m.actual[c] || 0]), this.trendFor(c).current, this.trendFor(c).previous])]);
            },
            destroyCharts() { Object.keys(CH).forEach(k => { try { CH[k].destroy(); } catch (e) { } delete CH[k]; }); },
            // One bar chart + one trend chart per currency (each chart is bound to a single currency, so labels never go stale).
            drawCharts() {
                if (typeof Chart === 'undefined' || this.tab !== 'dashboard') return;
                Object.keys(CH).forEach(id => { if (!document.getElementById(id)) { try { CH[id].destroy(); } catch (e) { } delete CH[id]; } });   // currency gone
                const pm = this.barRows, light = this.theme === 'light';
                Chart.defaults.color = light ? '#475569' : '#94a3b8'; Chart.defaults.borderColor = light ? 'rgba(203,213,225,.8)' : 'rgba(51,65,85,.55)'; Chart.defaults.font.size = 11;
                const base = cur => ({
                    responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
                    plugins: { legend: { labels: { boxWidth: 12, usePointStyle: true } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${cur} ${PRIV ? MASK : fmtNum(c.parsed.y)}` } } },
                    scales: { x: { grid: { display: false } }, y: { beginAtZero: true, title: { display: true, text: cur }, ticks: { callback: v => PRIV ? '•••' : compact.format(v) } } }
                });
                const mk = (id, type, data, cur) => {
                    const el = document.getElementById(id); if (!el) return;
                    if (CH[id] && CH[id].canvas !== el) { try { CH[id].destroy(); } catch (e) { } delete CH[id]; }
                    if (CH[id]) { CH[id].data = data; CH[id].update(); }
                    else CH[id] = new Chart(el, { type, data, options: base(cur) });
                };
                const bar = { borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: false, maxBarThickness: 48 };
                this.chartCurs.forEach(cur => {
                    const tr = this.trendFor(cur), k = this.cid(cur);
                    mk('chBar-' + k, 'bar', { labels: pm.map(m => m.label), datasets: [
                        { label: 'Planned (due dates)', data: pm.map(m => m.required[cur] || 0), backgroundColor: COLOR.obl, ...bar },
                        { label: 'Spent (expense log)', data: pm.map(m => m.actual[cur] || 0), backgroundColor: COLOR.act, ...bar }] }, cur);
                    const pr = arr => (arr.filter(v => v !== null).length < 3 ? 4 : (tr.labels.length > 14 ? 0 : 3));      // a lone point must stay visible
                    mk('chTrend-' + k, 'line', { labels: tr.labels, datasets: [
                        { label: this.winShort, data: tr.current, borderColor: COLOR.act, backgroundColor: COLOR.act, borderWidth: 2, tension: .25, spanGaps: false, pointRadius: pr(tr.current) },
                        { label: this.prevWin.label, data: tr.previous, borderColor: COLOR.prev, backgroundColor: COLOR.prev, borderWidth: 2, borderDash: [5, 4], tension: .25, spanGaps: false, pointRadius: pr(tr.previous) }] }, cur);
                });
            },

            /* ============================== import / export ============================== */
            exportSQLite() {
                if (!db) return;
                if (this.saveState === 'dirty' && (this.settings.autoSave || confirm('You have unsaved changes.\n\nOK = save them and export · Cancel = export the last saved version'))) this.persist({ toast: false });
                const name = `tracker_v${C.SCHEMA_VERSION}_${stamp()}.db`;
                try { C.inTx(db, () => { C.writeSetting(db, 'lastExport', name); C.writeSetting(db, 'exportPending', '0'); }); this.settings.lastExport = name; this.settings.exportPending = false; this.writeStore(); }
                catch (e) { console.error(e); }
                download(new Blob([db.export()], { type: 'application/x-sqlite3' }), name);
                if (this.draftCount || this.saveState === 'dirty') this.showToast(`Exported ${name}. Unsaved changes${this.draftCount ? ` and ${this.draftCount} draft row(s)` : ''} are NOT in this file.`, 'info');
                else this.showToast(`Exported ${name}.`);
            },
            exportCSV() {
                const rows = [['Type', 'Name / Item', 'Category', 'Amount', 'Currency', 'Frequency / Kind', 'Schedule', 'Start date', 'End date', 'Actual date', 'Commitment date', 'Linked commitment', 'Status', 'Method', 'Notes']];
                this.commitments.filter(c => !c._draft).forEach(c => rows.push(['Commitment', c.name, c.category, c.amount, c.currency, C.frequencyLabel(c), this.scheduleText(c), c.startDate, c.endDate, '', '', '', this.st(c).status, c.method, c.notes]));
                this.expenseLogs.filter(l => !l._draft).forEach(l => rows.push(['ExpenseLog', l.item, l.category, l.amount, l.currency, '', '', '', '', l.actualDate, l.commitmentDate, this.commitmentName(l.commitmentId), '', l.method, l.notes]));
                this.events.filter(e => !e._draft).forEach(e => rows.push([e.kind, e.title, '', '', '', e.kind === 'Note' ? '' : C.repeatLabel(e), '', e.eventDate, e.endDate, '', '', '', this.evState(e), '', e.notes]));
                csvSave(rows, 'tracker_export_' + stamp() + '.csv');
                this.showToast('CSV exported successfully!');
            },
            async importSQLite(event) {
                const input = event.target, file = input.files && input.files[0];
                if (!file) return;
                try {
                    if (this.demo) { this.showToast('This is the demo. Exit the demo first, then import your file.', 'info'); return; }
                    if (!confirm('Importing replaces ALL current data in this browser (your file on disk is not changed). Continue?')) return;
                    if (await this.importBytes(new Uint8Array(await file.arrayBuffer()), file.name, { keepInbox: true })) this.cloudSchedule(true);      // the imported data is this device's newest state
                } finally { input.value = ''; }
            },
            // Shared by "Import DB" (a file) and "Restore" (a cloud backup). The caller has already asked for confirmation.
            // keepInbox: Claude's changes that were already handled here stay handled, so going back to an older copy does not apply them again.
            // Resolves to true only when the new data is also saved in this browser; else everything stays as it was.
            async importBytes(u8, name, { quiet = false, keepInbox = false } = {}) {
                try {
                    const SQL = await getSQL();
                    const candidate = new SQL.Database(u8), prev = db;
                    try {
                        const names = C.listTables(candidate);                   // throws "file is not a database" for other files
                        if (!names.length) throw new Error('this database is empty');
                        if (!names.some(n => ['commitments', 'expense_logs', 'events'].includes(n))) throw new Error('this file is not a tracker database');
                        C.ensureSchema(candidate);                               // older / newer / damaged files are rejected here
                        const fname = String(name || 'imported.db').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255);
                        C.inTx(candidate, () => { C.writeSetting(candidate, 'dbName', fname); C.writeSetting(candidate, 'exportPending', '0'); if (keepInbox && prev) C.mergeInboxLog(candidate, C.readInboxLog(prev)); });
                        db = candidate; clearTimeout(this._saveTimer); this.closeModal(); this.note.show = false; this.evImport.show = false;
                        this.loadDataFromDB();
                        if (!this.persist({ toast: false, mark: false })) throw new Error('there is no room for it in this browser. Your data was not changed');
                        this.runLogQuery();
                        if (prev) prev.close();
                        if (!quiet) this.showToast('Imported: ' + fname);
                        return true;
                    } catch (err) {
                        db = prev; try { candidate.close(); } catch (_) { } try { if (db) { this.loadDataFromDB(); this.saveState = 'saved'; this.runLogQuery(); } } catch (_) { }
                        throw err;
                    }
                } catch (err) { console.debug('Import rejected:', err.message); this.showToast('Import failed: ' + (err.message || 'invalid file'), 'error'); return false; }
            },

            /* ============================== private cloud backup (Google Drive / OneDrive) ============================== */
            cloud: { pending: false, promptLogin: false, needSignin: false, offline: false, conflict: null, hint: '', providers: [], auto: true, busy: false, error: '', ids: { google: '', ms: '' }, redirect: '', restore: { open: false, provider: '', files: [], loading: false } },
            cloudInit() {
                const B = window.CloudBackup; if (!B) return;
                const sync = () => { const st = B.status(); this.cloud.providers = st.providers; this.cloud.auto = st.auto; this.cloud.busy = st.busy; this.cloud.pending = st.pending; this.cloud.error = st.error; if (st.conflict) this.cloud.conflict = st.conflict; };
                B.onChange(sync); { const c = B.config(); this.cloud.ids = { google: c.googleClientId, ms: c.msClientId }; } this.cloud.redirect = B.redirectUri(); sync();
                B.setJsonMaker(bytes => this.cloudJson(bytes));      // OneDrive also gets a read-only JSON copy
                B.setAccountGuard((label, known, now) => confirm(`You signed in to ${label} with another account.\n\nThis device used: ${known.name || 'another account'}\nYou chose now: ${now.name || 'a different account'}\n\nEach account has its own backups. OK = move this device to the new account · Cancel = stay with the first one`));
                window.addEventListener('online', () => this.cloudSync());      // changes made while offline are uploaded now
                document.addEventListener('visibilitychange', () => { if (!document.hidden) this.cloudSync(); });      // back in front: another device may have saved
                setInterval(() => { if (!document.hidden) this.cloudSync(); }, 30 * 60 * 1000);                     // left open: check again every 30 minutes
            },
            get hasData() { return this.commitments.length + this.expenseLogs.length + this.events.length + this.spendYears > 0; },
            // The demo never touches the cloud: sample data must not be uploaded over (or mixed with) a real backup.
            cloudBlocked() { if (!this.demo) return false; this.showToast('This is the demo. Exit the demo to use cloud backup.', 'info'); return true; },
            /* On open (and when the app comes back to the front): sign in if needed, then keep this device and OneDrive in step. */
            async cloudStartup() {
                const B = window.CloudBackup; if (!B || !db || this.demo) return;
                const c = this.cloud; c.hint = '';
                if (!B.isConnected('ms') && !B.isConnected('google')) { c.promptLogin = store.get('tracker_cloud_prompt_off') !== '1'; return; }
                c.promptLogin = false;
                await this.cloudSync();
            },
            /* Compares this device with the OneDrive copy and does the one safe thing:
             *   cloud is newer, nothing changed here      -> load it
             *   only this device changed (or cloud empty) -> upload
             *   both changed, or this device has data and has never synced -> ask (never guess)                       */
            async cloudSync(interactive) {
                const B = window.CloudBackup; if (!B || this.demo || !B.isConnected('ms') || this._syncBusy || !db) return;
                if (!interactive && this.editorOpen) return;          // something is being edited: check again next time
                this._syncBusy = true; const c = this.cloud; c.hint = ''; let inSync = false;
                try {
                    const r = await B.checkSync('ms', !!interactive);
                    c.needSignin = r.action === 'signin'; c.offline = r.action === 'offline';
                    if (['signin', 'offline', 'off'].includes(r.action)) { if (interactive && r.error) this.showToast(r.error, 'error'); return; }
                    const first = !B.hasSynced('ms');
                    if (first || !B.account('ms')) await B.learnAccount('ms');
                    let act = r.action;
                    if (act === 'load' && (this.editing || (first && this.hasData))) act = 'conflict';      // never replace data silently
                    if (act === 'conflict' && !this.hasData && !this.editing) act = 'load';                // an empty device has nothing to lose
                    c.conflict = act === 'conflict' ? r.file : null;
                    if (act === 'load') inSync = await this.cloudLoad(r.file);
                    else if (act === 'empty') inSync = await this.cloudFirstBackup(first);
                    else if (act === 'upload' && !this.editing) inSync = this.cloudUploaded(await B.backupNow(() => this.cloudBytes(), { interactive: false }));      // not forced: a copy saved by another device a moment ago is noticed
                    else if (act === 'none') inSync = true;
                } catch (e) { c.hint = 'OneDrive check failed: ' + (e.message || e); }
                finally { this._syncBusy = false; }
                if (inSync) { await this.claudeInbox(); await this.spendInbox(); }          // only when this device and OneDrive are in step
            },
            cloudUploaded(r) { return !!r && (r.ms === 'ok' || r.ms === 'unchanged'); },
            // Loads the newer OneDrive copy - unless something was saved or opened here while it was downloading.
            async cloudLoad(file) {
                const B = window.CloudBackup, before = B.changeCount(), bytes = await B.download('ms', file);
                if (B.changeCount() !== before || this.editing) return false;          // the next check compares again and asks if both sides changed
                if (!(await this.importBytes(bytes, file.name, { quiet: true }))) return false;
                B.markSynced('ms', file); this.showToast('Loaded the newer copy from OneDrive.', 'info');
                return true;
            },
            /* The app folder of this account has no backup. That is normal for the very first device, but it is also what you
             * see after signing in with the wrong account - so a device with data asks before it starts a second set of backups. */
            async cloudFirstBackup(first) {
                const B = window.CloudBackup, a = B.account('ms'), who = a && a.name ? ` (${a.name})` : '';
                if (!this.hasData) { this.cloud.hint = `This OneDrive account${who} has no tracker backup. If you expected your data here, it is in another account: Settings → Switch account.`; return false; }
                if (this.editing) return false;
                if (first && !confirm(`This OneDrive account${who} has no tracker backup yet.\n\nIf your phone or another computer already makes backups, they are in ANOTHER account: press Cancel and connect with that one.\n\nOK = start new backups in this account`)) {
                    B.disconnect('ms'); this.showToast('Not connected, nothing was uploaded. Press Connect and choose the account your other devices use.', 'info'); return false;
                }
                return this.cloudUploaded(await B.backupNow(() => this.cloudBytes(), { interactive: false, force: true }));
            },
            /* ----- yearly spending files from the OneDrive app folder (format: SPENDING.md) -----
             * claude_spending.json says which claude_spending_<year>.json to load. The same care as the changes inbox: only when
             * nothing is being edited, a safety copy first, every id once, checked by the same rules as "Load file". */
            async spendInbox() {
                const B = window.CloudBackup; if (!B || !B.readAppFile || !B.isConnected('ms') || this._inboxBusy || !this.claudeIdle()) return;
                this._inboxBusy = true; const res = [];
                try {
                    const text = await B.readAppFile('ms', SP.INBOX.file), p = SP.parseLoads(text); if (p.missing) return;
                    const report = async (list, fileError) => { try { await B.writeAppFile('ms', SP.INBOX.resultFile, JSON.stringify({ app: 'Tracker', appVersion: this.appVersion, at: new Date().toISOString(), file: SP.INBOX.file, fileError: fileError || '', thisRun: list }, null, 1)); } catch (e) { console.warn('Could not write the spending result file:', e); } };
                    if (p.error) { if (this._spendErr !== text) { this._spendErr = text; await report([], p.error); } return; }
                    let ids = []; try { ids = JSON.parse(C.readSettings(db).spendInbox || '{}').ids || []; } catch (e) { }
                    const mark = list => C.writeSetting(db, 'spendInbox', JSON.stringify({ ids: list.slice(-100) })), tried = this._spendTried || (this._spendTried = new Set());
                    const todo = p.loads.filter(l => !ids.includes(l.id) && !tried.has(l.id)); if (!todo.length) return;
                    let safe = false;
                    for (const l of todo) {
                        const body = await B.readAppFile('ms', l.file); if (body === null) continue;          // the file is not there yet: look again next time
                        const f = SP.parseFile(body), bad = f.errors.length ? f.errors.join(' ') : f.data.year !== l.year ? `the file is for ${f.data.year}, not ${l.year}` : '';
                        if (bad) { tried.add(l.id); res.push({ id: l.id, year: l.year, status: 'rejected', reason: bad }); continue; }
                        if (!safe) { await B.keepCopy('ms', db.export(), 'claude'); safe = true; }          // if this fails, nothing is loaded
                        if (!this.claudeIdle()) return;
                        mark(ids.concat(l.id));
                        if (Spending.store(this.spendCtx(), f.data)) { ids.push(l.id); res.push({ id: l.id, year: l.year, status: 'loaded', lines: f.data.lines.length }); }
                        else { mark(ids); this.writeStore(); tried.add(l.id); res.push({ id: l.id, year: l.year, status: 'rejected', reason: 'the browser storage is full' }); }
                    }
                    if (!res.length) return;
                    Spending.reload(); await report(res, '');
                    const items = res.map(x => ({ id: x.id, ok: x.status === 'loaded', text: x.status === 'loaded' ? `My spending ${x.year}: ${x.lines} lines loaded` : `My spending ${x.year} was not loaded - ${x.reason}` }));
                    this.claude = { show: true, items: (this.claude.show ? this.claude.items : []).concat(items) };
                } catch (e) { console.warn('Yearly spending file:', e); }
                finally { this._inboxBusy = false; }
            },
            /* ----- Claude changes inbox (format: CLAUDE_CHANGES.md) -----
             * OneDrive file claude_changes.json -> checked and applied here with the app's own rules -> saved and backed up
             * as usual. Runs only when nothing is being edited and there is no conflict. Every change is handled once
             * (the handled ids are stored in the database). A safety copy of the data is saved to OneDrive first. */
            claude: { show: false, items: [] },
            claudeIdle() { return !!db && !this.demo && !this.cloud.conflict && !this.draftCount && this.saveState === 'saved' && !this.modal.show && !this.note.show && !this.evImport.show; },
            async claudeInbox() {
                const B = window.CloudBackup;
                if (!B || !B.readAppFile || !B.isConnected('ms') || this._inboxBusy || !this.claudeIdle()) return;
                this._inboxBusy = true;
                try {
                    const text = await B.readAppFile('ms', C.INBOX.file);
                    const p = C.parseInbox(text);
                    if (p.missing) return;
                    if (p.error) { await this.claudeReport(text, [], p.error); return; }
                    const handled = new Set(C.readInboxLog(db).ids);
                    if (!p.changes.some(c => !handled.has(c.id)) || !this.claudeIdle()) return;
                    await B.keepCopy('ms', db.export(), 'claude');        // safety copy; if it fails, nothing is applied
                    if (!this.claudeIdle()) return;                        // something changed while it was uploading: next time
                    let r;
                    try { r = C.applyInbox(db, p.changes, this.today, new Date().toISOString()); }
                    catch (e) { console.error(e); await this.claudeReport(text, [], 'could not apply (nothing was changed): ' + (e.message || e)); return; }
                    if (!r.results.length) return;
                    this.loadDataFromDB();
                    if (r.applied) this.settings.exportPending = true;
                    this.writeStore(true);                                 // saved on this device and backed up (.db + .json)
                    await this.claudeReport(text, r.results, '');
                    this.claude = { show: true, items: r.results.map(x => ({ id: x.id, ok: x.status === 'applied', text: (x.status === 'applied' ? { add: 'Added', update: 'Changed', done: 'Ticked done', undone: 'Re-opened', paid: 'Marked paid', skip: 'Marked not required' }[x.op] || 'Changed' : 'Skipped') + ': ' + (x.title || '(no title)') + (x.date ? ' (due ' + C.fmtDate(x.date) + ')' : '') + (x.status === 'applied' ? '' : ' - ' + x.reason) })) };
                } catch (e) { console.warn('Claude changes inbox:', e); }
                finally { this._inboxBusy = false; }
            },
            // Writes claude_changes_result.json, so Claude can see what happened. A file error is reported once per file version.
            async claudeReport(text, results, fileError) {
                const key = 'tracker_claude_report', sig = fileError ? fileError + '|' + String(text || '').length + '|' + String(text || '').slice(0, 200) : '';
                if (fileError && store.get(key) === sig) return;
                const out = { app: 'Tracker', appVersion: this.appVersion, at: new Date().toISOString(), file: C.INBOX.file, fileError: fileError || '', thisRun: results, recent: C.readInboxLog(db).log.slice().reverse() };
                try { await window.CloudBackup.writeAppFile('ms', C.INBOX.resultFile, JSON.stringify(out, null, 1)); store.set(key, sig); }
                catch (e) { console.warn('Could not write the Claude result file:', e); }
            },
            async cloudLoginMs() { await this.cloudConnect('ms'); },      // from the sign-in banner (a tap, so the popup is allowed)
            // Both sides changed: the copy that loses is first saved to OneDrive as "gowtham_tracker_kept_…" (see Restore…).
            async cloudResolve(useCloud) {
                const f = this.cloud.conflict, B = window.CloudBackup; if (!f || this.cloudBlocked()) return;
                try {
                    if (useCloud) {
                        if (!confirm('Replace the data on this device with the OneDrive copy?\n\nThis device\'s current data is first saved to OneDrive as a "kept" copy, so it can still be restored.')) return;
                        const cloudBytes = await B.download('ms', f);
                        if (this.hasData) await B.keepCopy('ms', this.cloudBytes(), 'device');
                        if (await this.importBytes(cloudBytes, f.name, { quiet: true })) { B.markSynced('ms', f); this.cloud.conflict = null; this.showToast('This device now shows the OneDrive copy.', 'info'); }
                    } else {
                        if (!confirm('Replace the OneDrive copy with this device\'s data?\n\nThe current OneDrive copy is first saved as a "kept" copy, so it can still be restored.')) return;
                        this.flush();
                        await B.keepCopy('ms', await B.download('ms', f), 'cloud');
                        const r = await B.backupNow(() => this.cloudBytes(), { interactive: true, force: true });
                        if (String(r.ms || '').startsWith('error')) throw new Error(String(r.ms).slice(7));
                        this.cloud.conflict = null; this.showToast('OneDrive now has this device\'s data.');
                    }
                } catch (e) { this.showToast('Could not finish: ' + (e.message || e) + ' Nothing was replaced.', 'error'); }
            },
            cloudDismissPrompt() { this.cloud.promptLogin = false; store.set('tracker_cloud_prompt_off', '1'); },
            // Read-only JSON copy of exactly the bytes being backed up (opened as a separate database, so the live one is untouched).
            async cloudJson(bytes) {
                const SQL = await getSQL(), copy = new SQL.Database(bytes);
                try {
                    const tables = {};
                    // Yearly spending has thousands of lines: this copy only says which years are there (all of it is in the .db file).
                    const mine = t => t.startsWith('spend_');
                    for (const t of C.listTables(copy).sort()) if (!mine(t)) tables[t] = C.rowsOf(copy, `SELECT * FROM "${t.replace(/"/g, '""')}"`);
                    const out = { app: 'Tracker', appVersion: this.appVersion, schemaVersion: C.getVersion(copy), exportedAt: new Date().toISOString(),
                        note: 'Read-only copy of gowtham_tracker_latest.db. The app never reads this file; make changes in the app.', tables, spendingYears: SP.listYears(copy).map(y => ({ year: y.year, loadedAt: y.loadedAt })) };
                    return JSON.stringify(out, (k, v) => v instanceof Uint8Array ? { base64: toB64(v) } : v, 1);
                } finally { copy.close(); }
            },
            cloudBytes() { if (!db || this.demo) throw new Error(this.demo ? 'The demo is never backed up.' : 'The database is not open yet.'); return db.export(); },   // only SAVED data is backed up, same as Export DB
            cloudSchedule(now) { if (window.CloudBackup && db && !this.demo) window.CloudBackup.schedule(() => db.export(), now ? 0 : 5000); },
            cloudSaveId(p) { window.CloudBackup.setClientId(p, this.cloud.ids[p]); },
            // Connecting only signs in. What happens next depends on what the drive already holds - an existing backup is
            // never replaced without asking.
            async cloudConnect(p, choose) {
                const B = window.CloudBackup; if (!B || this.cloudBlocked()) return;
                try {
                    if (this.saveState === 'dirty') this.flush();
                    await B.connect(p, choose);
                    this.cloud.promptLogin = false;
                    this.cloud.restore.open = false;                      // the list may be of another account
                    if (p === 'ms') {
                        this.cloud.needSignin = false; await this.cloudSync(true);
                        const a = B.account('ms'); if (B.isConnected('ms') && !this.cloud.conflict && !this.cloud.hint) this.showToast('OneDrive connected' + (a && a.name ? ': ' + a.name : '') + '.');
                        return;
                    }
                    const has = (await B.list(p)).some(f => f.name === 'gowtham_tracker_latest.db');
                    if (has && !this.hasData) { this.showToast('Connected. Google Drive already has backups - use Restore… to load one.', 'info'); return; }
                    if (has && !confirm('Google Drive already has a backup.\n\nOK = replace it with this device\'s data · Cancel = keep it (use Restore… to load it)')) { this.showToast('Connected. The existing backup was kept.', 'info'); return; }
                    await B.backupNow(() => this.cloudBytes(), { interactive: true, force: true });
                    this.showToast('Connected. Backup uploaded.');
                } catch (e) { this.showToast(e.message || 'Could not connect', 'error'); }
            },
            cloudDisconnect(p) { if (confirm('Disconnect from this account on this device? Existing backups in your drive are kept.')) { window.CloudBackup.disconnect(p); this.cloud.restore.open = false; if (p === 'ms') { this.cloud.conflict = null; this.cloud.needSignin = false; } } },
            async cloudBackupNow() {
                if (this.cloudBlocked()) return;
                if (this.cloud.conflict) { this.showToast('OneDrive and this device both changed. Choose which copy to keep in the bar at the top first.', 'info'); return; }
                try {
                    if (this.saveState === 'dirty' && !this.settings.autoSave) { if (confirm('You have unsaved changes. OK = save them first · Cancel = back up the last saved version')) this.persist({ toast: false }); } else this.flush();
                    // not forced for OneDrive: a copy saved by another device is detected instead of being overwritten
                    const r = await window.CloudBackup.backupNow(() => this.cloudBytes(), { interactive: true, force: !window.CloudBackup.isConnected('ms') });
                    if (r.ms === 'conflict') { this.showToast('OneDrive has a newer copy from another device. Choose which copy to keep.', 'info'); return; }
                    const bad = Object.entries(r).filter(([, v]) => String(v).startsWith('error'));
                    this.showToast(bad.length ? 'Backup problem: ' + bad.map(b => b[1]).join('; ') : (Object.values(r).every(v => v === 'unchanged') ? 'Already backed up - nothing has changed.' : 'Backup uploaded.'), bad.length ? 'error' : 'success'); }
                catch (e) { this.showToast(e.message || 'Backup failed', 'error'); }
            },
            async cloudRestoreOpen(p) {
                if (this.cloudBlocked()) return;
                const R = this.cloud.restore; R.open = true; R.provider = p; R.files = []; R.loading = true;
                try {
                    R.files = await window.CloudBackup.list(p);
                    window.CloudBackup.learnAccount(p);                   // shows whose backups these are
                    if (!R.files.length) this.showToast('No backups found in that drive yet.', 'info');
                } catch (e) { this.showToast(e.message || 'Could not list backups', 'error'); R.open = false; }
                R.loading = false;
            },
            get restoreFrom() { return this.cloud.providers.find(p => p.key === this.cloud.restore.provider) || {}; },
            // Plain words for a backup file name.
            backupLabel(name) {
                if (name === 'gowtham_tracker_latest.db') return 'Latest copy';
                const day = /^gowtham_tracker_(\d{4}-\d{2}-\d{2})\.db$/.exec(name); if (day) return 'Daily copy of ' + C.fmtDate(day[1]);
                const kept = /^gowtham_tracker_kept_([a-z]+)_/.exec(name);
                return (kept && { claude: 'Before changes from Claude', restore: 'Before a restore', device: 'Device copy that was replaced', cloud: 'OneDrive copy that was replaced' }[kept[1]]) || 'Other copy';
            },
            async cloudRestore(f) {
                if (this.cloudBlocked()) return;
                if (!confirm(`Restore "${f.name}"?\n\nThis replaces ALL current data in this browser with that backup.` + (this.hasData ? ' The current data is first saved as a "Before a restore" copy.' : ''))) return;
                try {
                    const B = window.CloudBackup, p = this.cloud.restore.provider, u8 = await B.download(p, f);
                    if (this.hasData) await B.keepCopy(p, this.cloudBytes(), 'restore');          // if this fails, nothing is replaced
                    if (!(await this.importBytes(u8, f.name, { quiet: true, keepInbox: true }))) return;
                    this.cloud.restore.open = false;
                    if (f.name === 'gowtham_tracker_latest.db') { B.markSynced(p, f); if (p === 'ms') this.cloud.conflict = null; }
                    if (f.name !== 'gowtham_tracker_latest.db' || (p !== 'ms' && B.isConnected('ms'))) this.cloudSchedule(true);          // chosen on purpose: it becomes the new latest copy
                    this.showToast('Restored: ' + this.backupLabel(f.name) + '.');
                } catch (e) { this.showToast(e.message || 'Restore failed', 'error'); }
            },
            fmtWhen(iso) { if (!iso) return 'never'; const d = new Date(iso); return isNaN(d) ? 'never' : d.toLocaleString(); },
            clearAllData() {
                if (!confirm('Delete ALL commitments, expense logs and events? This cannot be undone.\n\nThe years in "My spending" are kept (remove them on that page).\n\nTip: use "Export DB" first if you want a backup.')) return;
                this.commitments = []; this.expenseLogs = []; this.events = []; this.skips = []; this.selectedRowIds = []; this.rev++; clearTimeout(this._saveTimer);
                try { C.writeSetting(db, 'dbName', ''); this.settings.dbName = ''; } catch (e) { }
                if (this.persist({ toast: false })) { this.refreshView(); this.refreshEvents(); this.runLogQuery(); this.showToast('All data cleared.'); }
            }
        };
    };
})();
