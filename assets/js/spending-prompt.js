/* spending-prompt.js - the prompt that makes the next yearly file, and the sample year of the demo. Adds to SpendCore.
 * This file is public, so the prompt text here is general. The owner's own rules, shops, accounts and closing balances are
 * added from the loaded data at the moment the prompt is shown. */
(function (root) {
    'use strict';
    const S = root.SpendCore || require('./spending-core.js');
    const money = v => S.r2(v).toFixed(2);

    const example = o => '{\n' + Object.entries(o).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n') + '\n}';

    /* What was learned in the loaded years: shop -> category, with an example of the text in the statement. */
    function shopList(years) {
        const m = new Map();
        years.slice().sort((a, b) => a.year - b.year).forEach(d => d.lines.forEach(t => {
            if (t.category === 'Not clear yet' || t.type === 'Instalment plan') return;
            const k = t.merchant + '|' + t.type; if (!m.has(k)) m.set(k, { merchant: t.merchant, type: t.type, n: 0, sum: 0, cats: new Map(), ex: '', plan: new Map() });
            const e = m.get(k); e.n++; e.sum += Math.abs(t.baseAmount); e.cats.set(t.category, (e.cats.get(t.category) || 0) + 1); e.ex = t.details || e.ex; if (t.budget) e.plan.set(t.budget, (e.plan.get(t.budget) || 0) + 1);
        }));
        const top = x => { const a = [...x].sort((p, q) => q[1] - p[1])[0]; return a ? a[0] : ''; };
        return [...m.values()].filter(e => e.n > 1 || e.sum >= 50).map(e => ({ merchant: e.merchant, type: e.type, category: top(e.cats), plan: top(e.plan), n: e.n, ex: e.ex.replace(/\s+/g, ' ').slice(0, 60) })).sort((a, b) => a.type.localeCompare(b.type) || a.category.localeCompare(b.category) || b.n - a.n);
    }

    function prompt(year, years) {
        const L = [], add = (...x) => L.push(...x), before = years.filter(d => d.year < year).sort((a, b) => b.year - a.year)[0], same = years.find(d => d.year === year), latest = same || before || years.slice().sort((a, b) => b.year - a.year)[0];
        const base = latest ? latest.base : 'AED', rules = latest ? latest.docs.rules.map(r => typeof r === 'string' ? r : r.text || '').filter(Boolean) : [];
        add(`# Task: read all my bank and card statements of ${year} and make the yearly spending file for my Tracker app`, '',
            `Read every statement of ${year}, put every line in a category, check all balances, and give me ONE JSON file named claude_spending_${year}.json. My app loads this file and shows it in "My spending". Do it with the same method, the same names and the same categories as before, so that the years can be compared.`, '',
            'Talk to me in simple, plain English. Use code for reading the files and for all sums; do not count by eye. Do not change my statements, my app or its database.', '');
        add('## 1. My statements', '', ...(rules.length ? ['Where the files are, and what they are, is in "My own rules" below.'] : ['I will attach the files, or tell you the folder. One folder for each account.']),
            `- List all files first. Then read every page of every file. Some files are pictures: read them by eye and check the sums.`,
            `- Tell me which account or month is missing for ${year}. Do not guess what is in a missing file.`,
            `- A folder can also have files of other years. Use only what belongs to ${year}. A card bill of January can start in December.`, '- If two files have the same days, use each line only once.', '- A file from a bank app can stop at a maximum number of lines. If the first day of a file is later than its period says, days are missing: ask me for a shorter file.', '');
        add('## 2. Method', '',
            '1. **Lines.** Take every line with: date in the statement, text, money out, money in, and the balance after it. Check each line with the balance.',
            '2. **Tally.** For every account and every month (for a card: every bill): opening + money in − money out = closing. For a card the balance is money I owe, so: opening + spent − paid = closing. It must match to 0.01, and each month must start with the closing of the month before. If it does not match, find the reason and tell me. Never add a line to make it match.',
            `3. **Go on from December.** The opening balance on 1 January is the money left from December ${year - 1}. Do not add lines that are not in a statement. If a salary for January was paid in December, it is already inside the opening balance.`,
            '4. **My own transfers.** Find both sides of every transfer between my own accounts (and between the people of this home): same amount, up to 3 days apart; with two currencies use the rate. Paying a card bill is an own transfer too. These lines have type "My own transfer" and are never spending or income.',
            `5. **Rate.** To add other currencies to ${base}, use the average rate of my own transfers of the year: all money that arrived divided by all money that was sent. Write how you got it in "rateNote". If there are no such transfers, ask me.`,
            '6. **Refunds.** A refund gets the same shop and category as the purchase, with the amount in "in". Spending is always after refunds.',
            '7. **Instalments.** Count the full price once, on the day of buying. The line that moves it to an instalment plan and the monthly instalments have type "Instalment plan", not spending.',
            '8. **Loans.** Money I borrow has type "Loan received". Paying a loan back is Spending, category "Loans".',
            '9. **Family and friends.** Money that goes to a person and comes back is type "Family and friends", apart from spending. Make a balance for each person. My rules below say which people are different.',
            '10. **Categories.** First use my shop list in section 5, then my own rules. For a new shop, use the category only when it is clear from the name. If it is not clear, use "Not clear yet" and ask me. **Do not guess.**',
            '11. **Fees.** Every bank fee is category "Bank fees". Write the reason in the fees list.',
            '12. **Private numbers.** Never write a full account number, card number, phone number, IBAN or ID number. Keep only the last 4 digits.',
            '13. **Questions.** Before you make the final file, ask me all questions at one time, biggest amounts first. After my answers, make the file. If I do not know something, leave it as "Not clear yet" with a question in the file.', '');
        const cats = new Set(S.CATEGORIES); years.forEach(d => d.lines.forEach(t => { if (t.type === 'Spending') cats.add(t.category); })); cats.delete('Not clear yet');
        add('## 3. Categories for spending', '', [...cats].join(' · ') + ' · Not clear yet', '', 'Use only these names. If a new one is really needed, ask me first.', '');
        add('## 4. My own rules', '', ...(rules.length ? rules.map(r => '- ' + r) : ['- (none yet)']), '');
        const fixes = years.flatMap(d => Object.entries(d.edits.cat).map(([k, v]) => { const p = k.split('|'); return `- ${p[0]}, ${p[4] || p[1]} → ${v}`; }));
        if (fixes.length) add('My corrections in the app (they are right, follow them):', '', ...fixes.slice(-80), '');
        const shops = shopList(years);
        if (shops.length) add(`## 5. My shop list (from ${years.map(d => d.year).sort().join(', ')})`, '', 'name | type | category | plan id | example of the text in the statement', '', ...shops.map(s => [s.merchant, s.type, s.category, s.plan || '-', s.ex].join(' | ')), '');
        else add('## 5. My shop list', '', 'Nothing yet. This is the first year.', '');
        if (before) {
            add(`## 6. What was left at the end of ${before.year}`, '', `The first opening balance of every account in ${year} must be the same as the closing balance of 31 December ${before.year}. My ${before.year} data goes up to these balances:`, '',
                ...S.accountsOf(before).map(a => `- ${a.account} (${a.kind}): ${money(a.closing)} ${a.currency}, last period ${a.rows[a.rows.length - 1].period || a.rows[a.rows.length - 1].month}`), '');
            if (before.info.covers && before.info.covers.note) add(`Note: ${before.info.covers.note} If the opening balances are different, the last days of ${before.year} are missing. Tell me, and offer to finish ${before.year} first.`, '');
            const open = S.ledgerOf(before).filter(l => l.status && !/closed|family|help/i.test(l.status)); if (open.length) add('Still open with people (go on with these balances and say when it is paid back):', '', ...open.map(l => `- ${l.who}: ${money(l.net)} ${l.currency}, ${l.status}. ${l.note || ''}`), '');
            if (before.docs.start.length) add('Still to pay or to get:', '', ...before.docs.start.map(s => `- ${s.item}: ${money(s.amount)} ${before.base}. ${s.note || ''}`), '');
        } else add('## 6. What was left from the year before', '', `I have no data of ${year - 1} in the app. Use the opening balances in the statements.`, '');
        if (same) add(`I already have ${year} in the app${same.info.covers && same.info.covers.to ? `, up to ${same.info.covers.to}` : ''}. Make the complete ${year} file again with all statements. It will replace the old one. Keep the same names.`, '');
        const plan = latest ? latest.docs.plan : [];
        add(`## 7. Plan for ${year + 1}`, '', `Make a plan for ${year + 1}, amounts for one month in ${base}. ${plan.length ? 'Use the same plan ids, names and groups:' : 'Use groups such as Income, Home, Car, Medical and insurance, Daily life, Saving.'}`, ...(plan.length ? ['', ...plan.map(p => `- ${p.id} | ${p.group} | ${p.name}`)] : []), '',
            '- The group "Income" holds the salaries, one row for each person (with "person").', '- Use the average of the year. If something changed in the year, use the months after the change. Leave one-time things out (mark those lines with "oneTime": true).',
            '- For rent, insurance and other bills that come in some months only, give "months": 12 numbers, one for each month from January, in the same proportion as this year. The app spreads the yearly amount over them.', '- Say in "note" how you got the number. Tell me which numbers are probably too low.', '- Every spending line needs the plan id of its group in "budget".', '');
        add('## 8. The file', '', 'One JSON object, UTF-8. Dates are "YYYY-MM-DD". Amounts are numbers, 0 or more, without commas. Leave out a list if it is empty.', '', '```json', example({
            format: S.FORMAT, version: S.VERSION, year, title: `My spending in ${year}`, created: 'YYYY-MM-DD', currency: base, rates: { INR: 25.5 }, rateNote: 'how the rate was made', covers: { from: `${year}-01-01`, to: `${year}-12-31`, note: 'what is not covered' },
            transactions: [{ date: `${year}-01-05`, person: 'Name', account: 'Account name', type: 'Spending', merchant: 'Shop', category: 'Groceries', text: 'text in the statement, private numbers masked', out: 25.5, in: 0, currency: base, budget: 'plan id', oneTime: false, question: '', source: 'file name, page 3' }],
            tally: [{ account: 'Account name', kind: 'bank or card', month: `${year}-01`, period: `Jan ${year}`, currency: base, lines: 40, opening: 100, in: 50, out: 25.5, closing: 124.5, note: '' }],
            files: [{ folder: 'BANK', file: 'name.pdf', covers: `Jan to Jun ${year}`, lines: 200, status: 'Read, or Not covered', note: '' }],
            transfers: [{ kind: 'Between my accounts', date: `${year}-01-03`, from: 'Account', amount: 100, currency: base, to: 'Account', dateIn: `${year}-01-03`, received: 100, currencyIn: base, rate: null }],
            repeating: [{ person: 'Name', kind: 'Bill', name: 'Internet', howOften: 'Every month', amount: '100.00 to 120.00', currency: base, times: 12, total: 1300, totalBase: 1300, lastPaid: `${year}-12-05`, status: 'Active, Finished or Not seen lately', accounts: 'Account', note: '' }],
            fees: [{ date: `${year}-03-01`, account: 'Account', fee: 'Late fee', amount: 50, currency: base, cause: 'why the bank took it' }],
            ledger: [{ who: 'Person', group: 'Friend', currency: base, sent: 500, received: 200, net: 300, status: 'To collect, Closed or Please check', note: '' }],
            notices: [{ title: 'Short finding with a number', text: 'One or two plain sentences' }], questions: [{ id: 'q1', title: 'Short title', question: 'What was this?', amounts: '4 lines, 200.00 out' }],
            plan: [{ id: 'rent', group: 'Home', name: 'House rent', amount: 4000, note: 'how I got it', months: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1] }],
            bigBills: [{ date: `${year}-02-20`, name: 'Rent cheque', amount: 12000, currency: base, base: 12000 }], start: [{ item: 'In my bank accounts now', amount: 5000, note: '', carry: true }], flow: [{ item: `Left from December ${year - 1}`, amount: 1000, note: '' }], rules: ['All rules of section 4, with the new things you learned from my answers']
        }), '```', '',
            `- "type" is one of: ${S.TYPES.join(', ')}.`, `- A card bill can start in December ${year - 1}. Keep these lines with their real date; the app does not count them in ${year}.`,
            `- "tally": one row for each account and month. A card bill belongs to the month of its bill date.`,
            `- "start": where I start in ${year + 1}. Bank money is plus, bills to pay are minus. "carry": true for the bank money and the card bills that are due in January.`,
            `- "flow": where all money went. First the money I had and got, then minus lines for spending, savings, family and so on, then the money left at the end as the last row. All rows before the last one must add up to the last row.`,
            '- "notices": the 8 to 15 most useful findings, biggest first. Check every number in them with code.', '- "question": the id of the question on all lines it is about.', '');
        add('## 9. Check before you give me the file', '', '- Every tally row matches, and all lines of an account together explain the change from its first opening to its last closing.', '- The number of lines is the same as in the statements. Exact double lines were checked: are they two real payments?',
            '- Own transfers: the two sides cancel each other. Tell me which ones have only one side, and why.', '- The same shop always has the same category.', '- No amount is counted two times (card bill and card shopping, instalments and full price).', '- Add the totals by category again from the final file, with new code.', '');
        add('## 10. Give me the file', '', `Give me claude_spending_${year}.json as a file, not as text in the chat. I load it in the app: My spending → Load file. The app checks it again.`,
            `If you can write to my OneDrive, you can put it in the app folder (Apps, the folder with gowtham_tracker_latest.db) and next to it a small file claude_spending.json: {"format":1,"loads":[{"id":"a new id","year":${year},"file":"claude_spending_${year}.json"}]}. Then the app loads it by itself. Never write to the .db files. Ask me before you do this.`, '',
            `At the end tell me in a few lines: total money in, total spending, the three biggest categories${before ? `, the change from ${before.year}` : ''}, what does not match, and what is missing.`);
        return L.join('\n');
    }

    /* ------------------------------------------------------------------ demo: an invented year with correct balances */
    function sample(year, toDate) {
        let seed = 97 + year; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }, between = (a, b) => S.r2(a + rnd() * (b - a));
        const T = [], bank = 'Sample Bank', card = 'Sample Card', p2 = n => String(n).padStart(2, '0'), end = toDate && toDate.startsWith(year + '-') ? toDate : `${year}-12-31`;
        const put = (m, d, account, type, merchant, category, amt, budget, extra) => { const date = `${year}-${p2(m)}-${p2(d)}`; if (date <= end) T.push(Object.assign({ date, person: 'Me', account, type, merchant, category, text: merchant.toUpperCase() + ' SAMPLE', out: amt > 0 ? S.r2(amt) : 0, in: amt < 0 ? S.r2(-amt) : 0, currency: 'AED', budget: budget || '', oneTime: false, source: 'sample' }, extra)); };
        for (let m = 1; m <= 12; m++) {
            put(m, 27, bank, 'Money in', 'Salary', 'Salary', -16500);
            if (m % 3 === 1) put(m, 5, bank, 'Spending', 'Apartment rent', 'Rent', 14000, 'rent');
            put(m, 9, bank, 'Spending', 'Electricity and water', 'Bills', between(380, 760), 'bills'); put(m, 12, card, 'Spending', 'Internet provider', 'Bills', 389, 'bills');
            for (let k = 0; k < 5; k++) put(m, 2 + k * 5, card, 'Spending', ['City Supermarket', 'Corner Grocery'][k % 2], 'Groceries', between(60, 420), 'food');
            for (let k = 0; k < 4; k++) put(m, 4 + k * 6, card, 'Spending', ['Noodle House', 'Cafe Garden', 'Pizza Place'][k % 3], 'Eating out', between(25, 160), 'fun');
            put(m, 15, card, 'Spending', 'Petrol station', 'Fuel', between(110, 190), 'car'); put(m, 18, card, 'Spending', 'Video streaming', 'Subscriptions', 39, 'fun');
            if (m === 3) put(m, 21, card, 'Spending', 'Furniture shop', 'Home', 3200, 'home', { oneTime: true }); if (m === 7) put(m, 8, card, 'Spending', 'Airline', 'Travel', 2850, 'trip'); if (m === 9) put(m, 14, card, 'Spending', 'Car insurance', 'Insurance', 2300, 'car');
            if (m === 5) { put(m, 6, bank, 'Family and friends', 'A friend', 'Friends', 1500); put(m, 24, bank, 'Family and friends', 'A friend', 'Friends', -1000); } if (m === 6) put(m, 11, bank, 'Spending', 'Unknown shop', 'Not clear yet', 275, 'other', { question: 'q1' });
        }
        // pay the card bill of the last month on the 25th
        const spent = m => S.r2(T.filter(t => t.account === card && t.type === 'Spending' && +t.date.slice(5, 7) === m).reduce((s, t) => s + t.out - t.in, 0));
        for (let m = 2; m <= 12; m++) { const v = spent(m - 1); if (v) { put(m, 25, bank, 'My own transfer', 'Card bill payment', 'Card bill payment', v); put(m, 25, card, 'My own transfer', 'Card bill payment', 'Card bill payment', -v); } }
        T.sort((a, b) => a.date.localeCompare(b.date));
        const tally = [], bal = { [bank]: 21500, [card]: 0 };
        [bank, card].forEach(a => { for (let m = 1; m <= +end.slice(5, 7); m++) { const L = T.filter(t => t.account === a && +t.date.slice(5, 7) === m), i = S.r2(L.reduce((s, t) => s + t.in, 0)), o = S.r2(L.reduce((s, t) => s + t.out, 0)), open = bal[a]; bal[a] = S.r2(a === card ? open + o - i : open + i - o); tally.push({ account: a, kind: a === card ? 'card' : 'bank', month: `${year}-${p2(m)}`, period: `${p2(m)}/${year}`, currency: 'AED', lines: L.length, opening: open, in: i, out: o, closing: bal[a], note: '' }); } });
        return { format: S.FORMAT, version: S.VERSION, year, title: `Sample year ${year}`, created: end, currency: 'AED', rates: {}, rateNote: '', covers: { from: `${year}-01-01`, to: end, note: 'Invented sample data.' }, transactions: T, tally, files: [{ folder: 'Sample', file: 'sample.pdf', covers: String(year), lines: T.length, status: 'Read', note: 'Invented' }],
            notices: [{ title: 'This is sample data', text: 'All shops and amounts are invented.' }], questions: [{ id: 'q1', title: 'Unknown shop', question: 'What was this payment?', amounts: 'AED 275.00 out' }],
            plan: [['pay', 'Income', 'Salary', 16500, { person: 'Me' }], ['rent', 'Home', 'Rent', 4667, { months: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0] }], ['bills', 'Home', 'Electricity, water and internet', 950], ['home', 'Home', 'Things for the home', 100], ['food', 'Daily life', 'Groceries', 1200], ['fun', 'Daily life', 'Eating out and subscriptions', 420], ['car', 'Car', 'Fuel and car insurance', 340], ['trip', 'Daily life', 'Holidays', 240], ['oth', 'Daily life', 'Other', 50]].map(([id, group, name, amount, x]) => Object.assign({ id, group, name, amount, note: 'Sample' }, x)),
            start: [{ item: 'In the bank', amount: bal[bank], note: '', carry: true }, { item: 'Card bill to pay', amount: -bal[card], note: '', carry: true }], rules: ['This is a sample rule.'] };
    }
    Object.assign(S, { prompt, shopList, sample });
    if (typeof module !== 'undefined' && module.exports) module.exports = S;
})(typeof window !== 'undefined' ? window : globalThis);
