/* backup.js - private cloud backup (Google Drive "appDataFolder" and OneDrive "App folder").
 *
 * Privacy model (the site itself is public, the backups are not):
 *  - No secret is stored in this repo. A "client ID" is public by design; it only says which app is asking.
 *  - You sign in with YOUR account; the browser then talks straight to Google / Microsoft. No server of ours is involved.
 *  - Only the minimum permission is requested: Google "drive.appdata" (a hidden folder only this app can open, it cannot
 *    see any of your other Drive files) and Microsoft "Files.ReadWrite.AppFolder" (the private Apps/<app name> folder).
 *  - Access tokens are kept in this browser's localStorage only, never inside the .db, so they are never exported or uploaded.
 *
 * Accounts: every Microsoft / Google account has its OWN app folder. Two devices only share backups when both use the same
 * account, so the account of a connection is remembered, shown in Settings, suggested at the next sign-in, and never
 * changed without asking (see signInChecked).
 */
(function () {
    'use strict';
    const LS = 'tracker_cloud_v1';
    const FILE_LATEST = 'gowtham_tracker_latest.db';
    const SNAP_PREFIX = 'gowtham_tracker_', SNAP_RE = /^gowtham_tracker_(\d{4}-\d{2}-\d{2})\.db$/;
    const KEEP_DAILY = 14, KEPT_PREFIX = 'gowtham_tracker_kept_';
    // Read-only JSON copy of the same saved database, written next to the .db in OneDrive only. Other tools can read
    // JSON but not .db. The app never reads it back: restore, sync and conflicts use the .db files alone.
    const FILE_JSON = 'gowtham_tracker_latest.json';
    // Claude changes inbox (OneDrive only): the only other files this code may read or write by name. Never a .db file.
    // Yearly spending files (SPENDING.md): the list, its result, and (read only) the file of one year.
    const APP_FILES = ['claude_changes.json', 'claude_changes_result.json', 'claude_spending.json', 'claude_spending_result.json'], YEAR_FILE = /^claude_spending_\d{4}\.json$/;
    const G_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
    const MS_SCOPE = 'Files.ReadWrite.AppFolder offline_access';
    const MS_AUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';   // personal Microsoft accounts (OneDrive personal)
    const GRAPH = 'https://graph.microsoft.com/v1.0';
    const DEFAULTS = (window.CLOUD_BACKUP_CONFIG || {});

    /* ---------- tiny state store (localStorage, never throws) ---------- */
    function load() { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; } }
    function save(s) { try { localStorage.setItem(LS, JSON.stringify(s)); return true; } catch (e) { return false; } }
    // { googleClientId, msClientId, auto, on:{p}, google:{token,exp}, ms:{token,exp,refresh}, account:{p:{id,name,folder}}, dirty }
    // Sync marks, per provider and only valid for its account: last, lastHash, cloudMod, jsonHash (see forgetMarks).
    let state = load();
    const persist = () => save(state);
    const listeners = [];
    const emit = () => listeners.forEach(f => { try { f(api.status()); } catch (e) { } });

    const redirectUri = () => new URL('oauth.html', location.href).href;
    const clientId = p => (p === 'google' ? (state.googleClientId || DEFAULTS.googleClientId) : (state.msClientId || DEFAULTS.msClientId)) || '';
    const now = () => Date.now();
    const isOn = p => !!(state.on && state.on[p]);
    const accountOf = p => (state.account || {})[p] || null;
    const setAccount = (p, a) => { state.account = Object.assign({}, state.account, { [p]: a }); persist(); emit(); };
    // A failure that has nothing to do with the sign-in (offline, server busy): try again later, never ask to sign in for it.
    const temporary = msg => { const e = new Error(msg); e.temporary = true; return e; };
    const send = (url, opts) => fetch(url, Object.assign({ cache: 'no-store' }, opts)).catch(() => { throw temporary('No connection to ' + new URL(url).host + ' (are you offline?)'); });
    const todayStr = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

    function loadScript(src) {
        return new Promise((res, rej) => {
            const s = document.createElement('script'); s.src = src; s.async = true;
            s.onload = res; s.onerror = () => rej(new Error('Could not load ' + new URL(src).host + ' (are you offline?)'));
            document.head.appendChild(s);
        });
    }
    async function sha(u8) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', u8)); return Array.from(h, b => b.toString(16).padStart(2, '0')).join(''); }
    const b64url = u8 => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const rand = n => b64url(crypto.getRandomValues(new Uint8Array(n)));

    /* ---------- Google: Identity Services token client (implicit, appdata scope) ---------- */
    let gClient = null;
    async function googleToken(interactive, choose) {
        const g = state.google;
        if (!choose && g && g.token && g.exp > now() + 60000) return g.token;
        const id = clientId('google'); if (!id) throw new Error('Add your Google client ID first.');
        if (!(window.google && google.accounts && google.accounts.oauth2)) await loadScript('https://accounts.google.com/gsi/client');
        return signInChecked('google', () => new Promise((resolve, reject) => {
            gClient = google.accounts.oauth2.initTokenClient({
                client_id: id, scope: G_SCOPE, login_hint: choose ? '' : (accountOf('google') || {}).name || '',
                callback: r => {
                    if (r.error) return reject(new Error(r.error_description || r.error));
                    state.google = { token: r.access_token, exp: now() + (Number(r.expires_in) || 3600) * 1000 }; persist(); resolve(r.access_token);
                },
                error_callback: e => reject(new Error(e && e.type === 'popup_failed_to_open' ? 'Sign-in popup was blocked. Tap "Reconnect".' : (e && (e.message || e.type)) || 'Google sign-in failed'))
            });
            // prompt '' = silent when consent was already given; interactive first connect lets Google ask
            gClient.requestAccessToken({ prompt: choose ? 'select_account' : interactive ? 'consent' : '' });
        }));
    }

    /* ---------- Microsoft: OAuth code + PKCE in a popup (oauth.html relays the result) ---------- */
    async function msTokenRequest(params) {
        const r = await send(MS_AUTH + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
        const j = await r.json().catch(() => ({}));
        if (r.status === 429 || r.status >= 500) throw temporary('Microsoft sign-in is busy. Try again in a minute.');
        if (!r.ok) { const e = new Error(j.error_description || j.error || 'Microsoft sign-in failed'); e.code = j.error; throw e; }
        state.ms = { token: j.access_token, exp: now() + (Number(j.expires_in) || 3600) * 1000, refresh: j.refresh_token || (state.ms && state.ms.refresh) || '' }; persist();
        return j.access_token;
    }
    async function msInteractive(choose) {
        const id = clientId('ms'); if (!id) throw new Error('Add your Microsoft application (client) ID first.');
        const verifier = rand(48), challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))), st = rand(16);
        const hint = choose ? '' : (accountOf('ms') || {}).name || '';          // go straight to the account this device already uses
        const url = MS_AUTH + '/authorize?' + new URLSearchParams(Object.assign({ client_id: id, response_type: 'code', redirect_uri: redirectUri(), response_mode: 'query', scope: MS_SCOPE, state: st, code_challenge: challenge, code_challenge_method: 'S256' }, hint.includes('@') ? { login_hint: hint } : { prompt: 'select_account' }));
        const code = await new Promise((resolve, reject) => {
            const w = window.open(url, 'ms_oauth', 'width=520,height=680'); if (!w) return reject(new Error('Sign-in popup was blocked. Allow popups for this site and try again.'));
            const done = fn => v => { clearInterval(t); removeEventListener('message', onMsg); fn(v); };
            const ok = done(resolve), bad = done(reject);
            const onMsg = ev => {
                if (ev.origin !== location.origin || !ev.data || ev.data.type !== 'tracker-oauth') return;
                if (ev.data.state !== st) return bad(new Error('Sign-in state mismatch - try again.'));
                ev.data.error ? bad(new Error(ev.data.error_description || ev.data.error)) : ok(ev.data.code);
            };
            addEventListener('message', onMsg);
            const t = setInterval(() => { if (w.closed) bad(new Error('Sign-in window was closed.')); }, 600);
        });
        return msTokenRequest({ client_id: id, grant_type: 'authorization_code', code, redirect_uri: redirectUri(), code_verifier: verifier, scope: MS_SCOPE });
    }
    let refreshing = null;                                    // one refresh at a time, shared by everything that waits for a token
    const msRefresh = refresh => refreshing || (refreshing = msTokenRequest({ client_id: clientId('ms'), grant_type: 'refresh_token', refresh_token: refresh, scope: MS_SCOPE }).finally(() => { refreshing = null; }));
    async function msToken(interactive, choose) {
        const m = state.ms;
        if (!choose) {
            if (m && m.token && m.exp > now() + 60000) return m.token;
            if (m && m.refresh) { try { return await msRefresh(m.refresh); } catch (e) { if (e.temporary || !interactive) throw e; } }
            if (!interactive) throw new Error('Microsoft sign-in expired. Tap "Reconnect".');
        }
        return signInChecked('ms', () => msInteractive(choose));
    }

    /* ---------- which account is this? ---------- */
    let guard = null;             // the app's question "use the other account?" : (provider label, known account, new account) -> true / false
    // Runs a sign-in window and checks who signed in. When it is another account than this device used before, nothing is
    // switched unless the user says so; and after a switch the old sync marks are dropped, because they describe files of
    // the other account (keeping them could load or upload the wrong data without a question).
    async function signInChecked(p, signIn) {
        const before = state[p], known = accountOf(p), token = await signIn();
        const who = await providers[p].whoami(token).catch(() => null);
        if (known && (!who || who.id !== known.id)) {
            if (!(who && guard && await guard(providers[p].label, known, who))) {
                if (before) state[p] = before; else delete state[p];
                persist(); emit();
                throw new Error(who ? `Nothing was changed. This device still belongs to ${known.name || 'the first account'}.` : 'Could not check which account signed in. Nothing was changed; try again.');
            }
            forgetMarks(p);
        } else if (!known && (state.cloudMod || {})[p]) {
            // Synced before 8.4, when the account was not remembered: the marks count only if this drive still holds that copy.
            const same = await providers[p].list(token).then(fs => fs.some(f => f.name === FILE_LATEST && f.modified === state.cloudMod[p])).catch(() => false);
            if (!same) dropSyncMarks(p);
        }
        if (who) setAccount(p, who);
        return token;
    }
    function dropSyncMarks(p) { ['lastHash', 'cloudMod', 'jsonHash'].forEach(k => { if (state[k]) delete state[k][p]; }); persist(); }
    function forgetMarks(p) {
        ['last', 'lastHash', 'cloudMod', 'jsonHash', 'account'].forEach(k => { if (state[k]) delete state[k][p]; });
        if (p === 'ms') { conflictFile = null; appFiles = null; appText.clear(); }
        persist();
    }

    /* ---------- provider operations: list / upload / download / remove ---------- */
    async function call(url, token, opts = {}) {
        const r = await send(url, Object.assign({}, opts, { headers: Object.assign({ Authorization: 'Bearer ' + token }, opts.headers || {}) }));
        if (!r.ok) { let m = ''; try { const j = await r.json(); m = (j.error && (j.error.message || j.error)) || ''; } catch (e) { } const e = new Error((m || 'HTTP ' + r.status)); e.status = r.status; throw e; }
        return r;
    }
    // Runs fn(token); when the drive refuses the token, gets a new one and tries once more.
    async function withToken(p, interactive, fn) {
        const t = await providers[p].token(interactive);
        try { return await fn(t); }
        catch (e) {
            if (e.status !== 401) throw e;
            if (state[p]) state[p].exp = 0;
            return fn(await providers[p].token(interactive));
        }
    }
    // For taps: silent when the sign-in is still good, else the sign-in window. Being offline never opens that window.
    const withAnyToken = (p, fn) => withToken(p, false, fn).catch(e => { if (e.temporary || e.status) throw e; return withToken(p, true, fn); });
    const MAX_PAGES = 50;          // drives answer long lists in pages; all of them are read
    const plainPath = s => { try { return decodeURIComponent(s); } catch (e) { return s; } };
    const providers = {
        google: {
            label: 'Google Drive', token: googleToken,
            async whoami(t) {
                const u = (await (await call('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,permissionId)', t)).json()).user || {};
                if (!u.permissionId) throw new Error('No account in the answer');
                return { id: String(u.permissionId), name: u.emailAddress || u.displayName || '', folder: '' };
            },
            async list(t) {
                const out = [], q = { spaces: 'appDataFolder', pageSize: '200', fields: 'nextPageToken,files(id,name,size,modifiedTime)', orderBy: 'modifiedTime desc' };
                for (let i = 0; i < MAX_PAGES; i++) {
                    const j = await (await call('https://www.googleapis.com/drive/v3/files?' + new URLSearchParams(q), t)).json();
                    out.push(...(j.files || []));
                    if (!j.nextPageToken) break;
                    q.pageToken = j.nextPageToken;
                }
                return out.map(f => ({ id: f.id, name: f.name, size: Number(f.size) || 0, modified: f.modifiedTime }));
            },
            async put(t, name, bytes, existing) {
                if (existing) return call('https://www.googleapis.com/upload/drive/v3/files/' + existing.id + '?uploadType=media', t, { method: 'PATCH', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
                const b = '----trk' + rand(9), meta = JSON.stringify({ name, parents: ['appDataFolder'] });
                const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/octet-stream\r\n\r\n`, bytes, `\r\n--${b}--`]);
                return call('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', t, { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
            },
            async get(t, f) { return new Uint8Array(await (await call('https://www.googleapis.com/drive/v3/files/' + f.id + '?alt=media', t)).arrayBuffer()); },
            async del(t, f) { return call('https://www.googleapis.com/drive/v3/files/' + f.id, t, { method: 'DELETE' }); }
        },
        ms: {
            label: 'OneDrive', token: msToken,
            // The app folder knows its drive (= the account), who made it and where it is now (it can be moved in OneDrive).
            async whoami(t) {
                const j = await (await call(GRAPH + '/me/drive/special/approot?$select=id,name,parentReference,createdBy', t)).json(), at = j.parentReference || {}, u = (j.createdBy && j.createdBy.user) || {};
                if (!at.driveId) throw new Error('No account in the answer');
                return { id: String(at.driveId).toLowerCase(), name: u.email || u.displayName || '', folder: plainPath(String(at.path || '').replace(/^.*?root:/, '')) + '/' + (j.name || '') };
            },
            async list(t) {
                const all = []; let url = GRAPH + '/me/drive/special/approot/children?$select=id,name,size,lastModifiedDateTime,eTag,folder&$top=200';
                for (let i = 0; url && i < MAX_PAGES; i++) {
                    const j = await (await call(url, t)).json(), next = j['@odata.nextLink'] || '';
                    all.push(...(j.value || []));
                    url = next.startsWith(GRAPH + '/') ? next : '';
                }
                appFiles = { at: now(), tags: new Map(all.filter(f => !f.folder).map(f => [f.name, f.eTag || f.lastModifiedDateTime])) };
                return all.filter(f => !f.folder && /\.db$/i.test(f.name)).map(f => ({ id: f.id, name: f.name, size: f.size || 0, modified: f.lastModifiedDateTime || '' })).sort((a, b) => b.modified.localeCompare(a.modified));
            },
            async put(t, name, bytes) { const r = await call(GRAPH + '/me/drive/special/approot:/' + encodeURIComponent(name) + ':/content', t, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes }); const j = await r.json().catch(() => ({})); return { modified: j.lastModifiedDateTime || '' }; },
            async get(t, f) { return new Uint8Array(await (await call(GRAPH + '/me/drive/items/' + f.id + '/content', t)).arrayBuffer()); },
            async del(t, f) { return call(GRAPH + '/me/drive/items/' + f.id, t, { method: 'DELETE' }); },
            // text of a file in the app folder by name; null when it does not exist
            async getText(t, name) {
                try { return await (await call(GRAPH + '/me/drive/special/approot:/' + encodeURIComponent(name) + ':/content', t)).text(); }
                catch (e) { if (e.status === 404) return null; throw e; }
            }
        }
    };

    /* ---------- backup logic ---------- */
    let busy = false, timer = null, lastError = '', pending = false, seq = 0, conflictFile = null, jsonMaker = null;
    let appFiles = null;           // the app folder as last listed { at, tags: name -> version }, so inbox files are only downloaded when they changed
    const appText = new Map(), LIST_FRESH = 60000;           // name -> { tag, text } of the inbox files already read
    // Best effort: a failure here is recorded for this provider but never fails or undoes the .db backup.
    async function writeJson(p, P, t, bytes, hash) {
        if (p !== 'ms' || !jsonMaker || (state.jsonHash || {})[p] === hash) return;
        try {
            const text = await jsonMaker(bytes);
            await P.put(t, FILE_JSON, new TextEncoder().encode(text));
            state.jsonHash = Object.assign({}, state.jsonHash, { [p]: hash }); setLast(p, { jsonAt: new Date().toISOString(), jsonError: '' });
        } catch (e) { setLast(p, { jsonError: e.message || String(e) }); }
    }
    const setLast = (p, patch) => { state.last = Object.assign({}, state.last || {}, { [p]: Object.assign({}, (state.last || {})[p] || {}, patch) }); persist(); };

    async function backupNow(getBytes, opts = {}) {
        const interactive = !!opts.interactive, force = !!opts.force;
        const names = enabledProviders(); if (!names.length) throw new Error('Connect Google Drive or OneDrive first.');
        if (busy) return { skipped: 'busy' };
        busy = true; pending = false; clearTimeout(timer); emit();
        const results = {};
        try {
            const bytes = getBytes(), seqAtStart = seq, hash = await sha(bytes), settled = () => { if (seq === seqAtStart) state.dirty = false; };
            for (const p of names) {
                try {
                    if (!force && (state.lastHash || {})[p] === hash && (state.last || {})[p] && !state.last[p].error) {
                        results[p] = 'unchanged'; settled(); persist();
                        // .db already up to date; add the JSON copy if this device has not written it for this data yet (silent, no popup)
                        if (p === 'ms' && jsonMaker && (state.jsonHash || {})[p] !== hash) { try { await withToken(p, false, t => writeJson(p, providers[p], t, bytes, hash)); } catch (e) { } }
                        continue;
                    }
                    results[p] = await withToken(p, interactive, t => uploadTo(p, t, bytes, hash, force));
                    if (results[p] !== 'ok') continue;
                    settled(); setLast(p, { at: new Date().toISOString(), error: '' }); lastError = '';
                    await withToken(p, false, t => writeJson(p, providers[p], t, bytes, hash)).catch(() => { });
                } catch (e) {
                    lastError = e.message || String(e); setLast(p, { error: lastError }); results[p] = 'error: ' + lastError;
                }
            }
        } finally { busy = false; emit(); }
        return results;
    }
    // One provider: the latest copy, today's dated copy, and at most KEEP_DAILY dated copies. Returns 'ok' or 'conflict'.
    async function uploadTo(p, t, bytes, hash, force) {
        const P = providers[p], files = await P.list(t), byName = name => files.find(f => f.name === name), latest = byName(FILE_LATEST);
        // Never overwrite a cloud copy this device has not seen (another device saved it, or this device has
        // never synced). The app then asks which copy to keep. Only OneDrive reports the time needed for this.
        if (p === 'ms' && !force && latest && latest.modified !== ((state.cloudMod || {})[p] || '')) { conflictFile = latest; return 'conflict'; }
        const up = await P.put(t, FILE_LATEST, bytes, latest);
        if (p === 'ms') conflictFile = null;
        if (up && up.modified) state.cloudMod = Object.assign({}, state.cloudMod, { [p]: up.modified });
        persist();
        const snap = SNAP_PREFIX + todayStr() + '.db', today = byName(snap);          // one dated copy per day, so a bad day can be rolled back
        await P.put(t, snap, bytes, today || null);
        if (!today) {
            const old = files.filter(f => SNAP_RE.test(f.name)).sort((a, b) => b.name.localeCompare(a.name)).slice(KEEP_DAILY - 1);          // - 1: today's copy was just added
            for (const f of old) { try { await P.del(t, f); } catch (e) { } }
        }
        state.lastHash = Object.assign({}, state.lastHash, { [p]: hash }); persist();
        return 'ok';
    }
    const enabledProviders = () => ['google', 'ms'].filter(isOn);

    const api = {
        redirectUri,
        onChange(f) { listeners.push(f); },
        config() { return { googleClientId: state.googleClientId || DEFAULTS.googleClientId || '', msClientId: state.msClientId || DEFAULTS.msClientId || '' }; },
        setClientId(p, v) { state[p === 'google' ? 'googleClientId' : 'msClientId'] = String(v || '').trim(); persist(); emit(); },
        status() {
            const mk = p => ({ key: p, label: providers[p].label, hasId: !!clientId(p), connected: isOn(p), last: (state.last || {})[p] || {}, account: accountOf(p) });
            return { providers: [mk('google'), mk('ms')], auto: state.auto !== false, busy, error: lastError, pending: pending || !!state.dirty, conflict: conflictFile };
        },
        // Signs in only. Nothing is uploaded here: the app first looks at what the drive already holds, so a new or
        // empty device can never replace an existing backup just by connecting.
        // choose: show the account list, to move this device to another account.
        async connect(p, choose) {
            await providers[p].token(true, !!choose);
            state.on = Object.assign({}, state.on, { [p]: true }); persist(); lastError = ''; emit();
            await api.learnAccount(p);
        },
        // fn(label, known account, new account) -> true to move this device to the new account
        setAccountGuard(fn) { guard = typeof fn === 'function' ? fn : null; },
        // Reads name and folder of the connected account (best effort; also fills it in for connections made before 8.4).
        async learnAccount(p) {
            try {
                const who = await withToken(p, false, t => providers[p].whoami(t)), known = accountOf(p);
                if (isOn(p) && (!known || known.id === who.id)) setAccount(p, who);
            } catch (e) { }
            return accountOf(p);
        },
        // The local data was lost or set aside: compare with the drive as a new device would, never as "already in step".
        forgetSync(p) { state.dirty = false; dropSyncMarks(p); },
        changeCount() { return seq; },
        hasSynced(p) { return !!((state.cloudMod || {})[p]); },
        // Safety copy written before one side replaces the other (shown in Restore…; the newest 5 of each kind are kept).
        async keepCopy(p, bytes, tag) {
            const P = providers[p], d = new Date(), z = n => String(n).padStart(2, '0');
            const name = `${KEPT_PREFIX}${tag}_${todayStr()}_${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}.db`;
            return withAnyToken(p, async t => {
                await P.put(t, name, bytes, null);
                try {
                    const old = (await P.list(t)).filter(f => f.name.startsWith(`${KEPT_PREFIX}${tag}_`)).sort((a, b) => b.name.localeCompare(a.name)).slice(5);
                    for (const f of old) await P.del(t, f);
                } catch (e) { }          // the copy itself is saved; the clean-up can wait
                return name;
            });
        },
        disconnect(p) {
            state.on = Object.assign({}, state.on, { [p]: false }); delete state[p]; forgetMarks(p);
            persist(); emit();
        },
        setAuto(v) { state.auto = !!v; persist(); emit(); },
        // fn(bytes) -> JSON text of that database; called after each successful OneDrive .db backup
        setJsonMaker(fn) { jsonMaker = typeof fn === 'function' ? fn : null; },
        backupNow,
        /* Called after every save. Waits for quiet, then uploads silently (no popups). */
        schedule(getBytes, delay = 5000) {
            seq++; state.dirty = true; persist();          // this device has changes the cloud copy does not have
            if (state.auto === false || !enabledProviders().length) return;
            clearTimeout(timer); pending = true; emit();
            const run = () => { timer = null; backupNow(getBytes, { interactive: false }).then(r => { if (r && r.skipped === 'busy') timer = setTimeout(run, 2000); }).catch(e => { lastError = e.message; emit(); }); };
            timer = setTimeout(run, delay);
        },
        /* Compare this device with the cloud 'latest' copy. Never needs a popup (interactive:false).
         * none     : same as the cloud
         * load     : cloud changed, this device did not        -> safe to load the cloud copy
         * upload   : this device changed, cloud did not        -> back up
         * conflict : both changed since the last sync          -> the user must choose
         * empty    : nothing in the cloud yet                  -> back up
         * signin   : no usable sign-in (needs one tap)
         * offline  : no connection; nothing to do for the user  */
        async checkSync(p, interactive) {
            if (!isOn(p)) return { action: 'off' };
            let files;
            try { files = await withToken(p, !!interactive, t => providers[p].list(t)); }
            catch (e) { if (e.temporary) return { action: 'offline', error: e.message }; if (e.status && e.status !== 401) throw e; return { action: 'signin', error: e.message }; }
            const file = files.find(f => f.name === FILE_LATEST);
            if (p === 'ms') conflictFile = null;                         // decided again below, from what the drive holds now
            if (!file) return { action: 'empty' };
            const cloudChanged = file.modified !== ((state.cloudMod || {})[p] || ''), localChanged = !!state.dirty;
            if (!cloudChanged && !localChanged) return { action: 'none', file };
            if (cloudChanged && !localChanged) return { action: 'load', file };
            if (!cloudChanged && localChanged) return { action: 'upload', file };
            return { action: 'conflict', file };
        },
        // This device now holds exactly this cloud copy. (With OneDrive also on, a Google restore still has to go to OneDrive.)
        markSynced(p, file) {
            state.cloudMod = Object.assign({}, state.cloudMod, { [p]: file.modified }); if (state.lastHash) delete state.lastHash[p];
            state.dirty = p !== 'ms' && isOn('ms'); if (p === 'ms') conflictFile = null; persist(); emit();
        },
        isConnected: isOn,
        account: accountOf,
        async list(p) { return withAnyToken(p, t => providers[p].list(t)); },
        // Claude changes inbox: read / write one of APP_FILES in the OneDrive app folder. Silent (no sign-in popup).
        async readAppFile(p, name) {
            if (p !== 'ms' || !(APP_FILES.includes(name) || YEAR_FILE.test(name))) throw new Error('Not allowed: ' + name);
            const P = providers.ms;
            if (!appFiles || now() - appFiles.at > LIST_FRESH) return withToken(p, false, t => P.getText(t, name));
            const tag = appFiles.tags.get(name), have = appText.get(name);
            if (!tag) return null;                                       // not in the folder: no download needed
            if (have && have.tag === tag) return have.text;
            const text = await withToken(p, false, t => P.getText(t, name));
            if (APP_FILES.includes(name)) appText.set(name, { tag, text });          // (a yearly file is big and read once: not kept)
            return text;
        },
        async writeAppFile(p, name, text) {
            if (p !== 'ms' || !APP_FILES.includes(name)) throw new Error('Not allowed: ' + name);
            return withToken(p, false, t => providers.ms.put(t, name, new TextEncoder().encode(String(text))));
        },
        async download(p, file) { return withAnyToken(p, t => providers[p].get(t, file)); }
    };
    // Another tab of the app signed in, backed up or disconnected: use its state, so this tab never writes back an old one.
    addEventListener('storage', e => { if (e.key === LS || e.key === null) { state = load(); emit(); } });
    window.CloudBackup = api;
})();
