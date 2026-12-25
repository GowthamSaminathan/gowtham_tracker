# Tracker

A private tracker for recurring payments, everyday expenses, events and tasks. It runs entirely in your browser: there is no account and no server, and your data stays on your device unless you turn on backup to your own OneDrive or Google Drive.

- **Use it:** <https://tracker.gowthams.com>
- **Try it with sample data:** <https://tracker.gowthams.com/?demo=1>

Current version: 8.4.0

## What it does

| Tab | What you do there |
|---|---|
| Dashboard | Pick a time window with one tap. Reminders show tasks and events that are overdue or due today. Then every due date in the window, which you can act on directly, followed by totals per currency and charts. |
| Pay Commitments | Your recurring payments: rent, loans, bills, subscriptions, insurance. Every N months or every N years (monthly, every 3 months, yearly, every 2 or 5 years…), or one-time. |
| Expense Log | Everything actually spent. A payment for a commitment is a log row linked to that due date. |
| Events, Tasks & Notes | Days to remember (birthdays, renewals), things to tick off (a daily lesson, a weekly call) and free-text notes without a date. Events and tasks can repeat every N days, weeks, months or years, with an optional end date. |
| Spending | One full year of bank and card statements: where the money went, balances month by month, repeating payments, and a plan for the next year. Pick the year at the top. |
| Settings | Auto-save, theme, privacy mask, demo, export/import, cloud backup. |

Amounts in different currencies are never added together; every total is shown per currency.

## Getting started

**In a browser.** Open the link above. A browser that has never opened the app starts in the demo, so you can look around first. Choose **Use my own data** to start your own empty tracker.

**As an app on Android.** Open the site in Chrome, then menu → **Install app** (or *Add to Home screen*). It opens full screen with its own icon and works offline. On iPhone use Safari → Share → *Add to Home Screen*; on a computer use the install icon in the address bar.

**From a folder, with no internet.** Download the repository and double-click `index.html`. Keep the `assets` folder next to it. Cloud backup and installing as an app need the hosted site; everything else works from the folder.

## Paying, pausing and skipping

Select a commitment in **Pay Commitments** (tap a card on a phone, tick a row on a computer) and use the bar at the bottom. The same actions are on the **Dashboard**: open the ⋮ menu on a row of *Due dates & still to pay*, or tick several rows and use the buttons above the list.

| Action | What it does | When to use it |
|---|---|---|
| Mark paid | Adds an Expense Log row linked to that due date. | You paid it. |
| Mark pending | Removes that payment again. | You marked it by mistake. |
| Not required | Settles one due date without a payment. Nothing is logged, it is never overdue, and it is left out of the totals. Undo with **Required again**. | A payment you do not have to make this time. |
| Pause | Leaves this month's due date out of this month's totals. Ends by itself when the month changes; if still unpaid it then counts as overdue. | You will pay later and want this month's picture without it. |
| Archive | Moves the commitment out of every calculation until you restore it (Pay → Archived). Past payments stay in the log. | A commitment that has ended or is on hold. |

### A payment belongs to its due date

"Mark paid" settles one due date, whenever the money actually left. A yearly bill due on 19 December and paid on 31 October therefore counts as paid in the December window, under *Planned to pay* and *Paid so far*, while the money shows under *Spent* in October. The due-date row says when it was paid (`paid 31 Oct (early)`), and *Paid so far* notes how much of it was paid in another month.

### Statuses

Status is worked out from the due dates and the linked payments; it is never stored, so it cannot go out of sync.

| Status | Meaning |
|---|---|
| Overdue | A due date before today is unpaid. |
| Pending | Something is still to pay this month. |
| Paid | Nothing overdue and this month's due date is paid. |
| Skipped | This month's due date was marked *not required*. |
| Paused | Paused for this month. |
| Upcoming | Not started yet, or nothing is due this month. |
| Completed | It has an end date and every due date is paid or marked not required. |
| Archived | In the archive. |

## Repeat intervals

**Payments.** In the edit form, set *Repeats every* to a number and *months* or *years*: `1 month` is monthly, `3 months` is quarterly, `2 years` is every second year. For anything other than plain monthly you also pick the month it is first due; it repeats from there. The table on a computer has the same number and unit fields. Intervals go up to 120.

**Events and tasks.** Set *Repeats* to every N days, weeks, months or years, counted from the date you enter. An event always shows its next date. A task is ticked off for its current date and opens again by itself on the next one, so a daily task is due again every morning. A missed weekly or monthly task stays overdue until you tick it or its next date arrives. Give a repeating item an *End date* to stop it; leave it empty for no end. After the end date it shows as *Ended* and leaves the reminders.

## Events, tasks and notes

- **Notes on anything.** The note icon on a row opens an editor for as many lines as you like. A **Note** is its own kind of row: a title and text, no date.
- **Priority.** Every event, task and note can be normal, yellow or red. Tap the flag on a phone card, or the row number in the table, to step through the three; it is saved at once. Red rows sort first, then yellow, then normal. Rows that are done, ended or past stay at the bottom whatever their colour.
- **Search and filters.** Search looks in titles and notes. Filter by kind, status, how it repeats, priority, and a range for the next date, or hide what is done, ended or past.
- **New rows start as a task.** Change the kind to Event or Note in the row or the form.
- **Reminders.** The dashboard lists tasks and events that are overdue or due today, with a tick button for tasks, and folds the next 45 days below. The Events button in the navigation shows how many are waiting.

### Bulk import from CSV

*Import CSV* on the Events tab adds many rows at once. It shows what it read and what it could not read, with line numbers, and adds nothing until you confirm. Rows are added to what you have; a row that is already there is left out, so importing the same file twice is harmless. *Example file* downloads a file to fill in.

| Column | Values |
|---|---|
| Title | Required |
| Kind | `Event`, `Task` or `Note`. Empty means Task |
| Date | Required except for notes. `2026-11-15`, `15/11/2026` or `15 Nov 2026`. Day comes first in slash dates |
| Repeat | `None`, `Day`, `Week`, `Month`, `Year`. Also `daily`, `weekly`, `Every 2 weeks` |
| Every | A whole number, 1–120. Empty means 1 |
| End date | Optional, for repeating rows |
| Priority | `Normal`, `Yellow` or `Red`. Also `high`, `medium`, or 0–2. Empty means Normal |
| Notes | Optional; may span several lines inside quotes |

Columns can be in any order and extra columns are ignored. A spreadsheet set to month-first dates would turn 5 March into 3 May, so check dates where the day is 12 or lower.

## My spending (one year of statements)

The **Spending** tab shows a full year from your bank and card statements. Each year is one file (`claude_spending_<year>.json`) that an AI chat makes from the statements.

1. Open **Spending → AI prompt**, choose the year and press **Copy prompt**.
2. Paste it in a new AI chat together with the statements, and answer its questions.
3. Press **Load file** and choose the file you got. **Balances → Checks** shows if everything matches.

- **Years.** The year list at the top switches between the loaded years. With two or more years there is a **Years** tab that puts them side by side. Loading a year again replaces it; your own changes for that year stay.
- **It goes on from December.** A year starts with the bank balances of 1 January, which is the money left from December. If the year before is loaded, the app checks that every account starts with the amount that was left.
- **Your changes.** Press a category in *All lines* to change it, for one line or for all lines of that shop. Plan numbers and answers are saved too.
- **The prompt grows with you.** It is made on your device from the loaded years: your rules, shops, categories, corrections and last balances. None of that is in this repository. It holds private information, so give it only to a chat you trust.

It does not change the Pay, Expense Log or Events data. The file format is in [SPENDING.md](SPENDING.md).

## Exports

| Where | What you get |
|---|---|
| Header, *Export DB* | The whole database as a `.db` file |
| Header or Settings, *CSV* | Everything in one CSV |
| Pay, Expense Log and Events tabs, *Export* | The rows that tab is showing, with its search, filters and sort applied. The Expense Log export includes every matching row, not only the page on screen |
| Spending, *Export* | The chosen year as a file, with your changes. It can be loaded again on any device |
| Dashboard, CSV button on the due-dates card | Totals of the window per currency, the due dates as filtered on screen, and the reminders |

Exports always contain the real values, also while the privacy mask is on. The Events export has the same columns as the import, so it can be edited and imported elsewhere; done marks are not carried over.

## Privacy mask

The eye button in the header (also in Settings → Privacy) hides amounts (`AED ••••`) and shows only the first letters of payment names (`Re••••`) in lists, totals and charts. It changes only how this device displays the data. Exports and backups keep the real values, and opening a row to edit it shows them.

## Demo

The demo fills the app with invented sample data: about two dozen commitments in three currencies, a year of payments, six months of everyday spending, and events and repeating tasks. It always shows a mix of paid, pending, overdue, paused and skipped items.

The demo lives in memory only. It is never saved in the browser and never backed up, and it does not touch your own data. Open it from Settings → Demo, with `?demo=1` on the address, or share that link with someone.

## Where your data is

Your data is a SQLite database kept in this browser's storage on this device. A different browser or device has its own separate data.

- **Export DB** downloads the database as a `.db` file. **Import DB** replaces the current data with a file.
- **Export CSV** writes a spreadsheet-friendly copy.
- Clearing the browser's site data deletes the app's data, so keep an export or turn on cloud backup.

## Cloud backup and sync

Backup is optional. It sends the saved database from your device straight to **your own** OneDrive or Google Drive. No other server is involved, and the app asks only for its own app folder, so it cannot see your other files.

| | OneDrive | Google Drive |
|---|---|---|
| Permission | `Files.ReadWrite.AppFolder` (the `Apps/<app name>` folder) | `drive.appdata` (a hidden app folder) |
| Backup after each save | Yes | Yes |
| Loads the newer copy when the app opens | Yes | No, use Restore |
| Sign-in lasts | About a day | About an hour |

What is kept in the drive: `gowtham_tracker_latest.db`, one dated copy per day for the last 14 days, and up to five "kept" copies of each kind (made when one side replaced the other, before a restore, or before changes from Claude). OneDrive also gets `gowtham_tracker_latest.json`, a read-only JSON copy of the same saved data (all tables except the lines of My spending, which would make it very big), written after each successful backup. The app never reads it back; restore and sync use the .db files only. (The file names in the drive are unchanged from earlier versions so existing backups keep working.)

**Use the same account on every device.** Every Microsoft or Google account has its own app folder, so a phone and a laptop that use two accounts make two separate sets of backups and never see each other's changes. Settings → Private cloud backup shows the account and the folder of this device. The app suggests the same account when you sign in again, asks before it moves to another one, and asks before it starts new backups in an account that has none. **Switch account** moves a device: if both sides have data you choose which copy to keep, and the other one is saved as a "kept" copy.

**Do not move or delete the app folder in OneDrive.** OneDrive follows the folder when it is moved, but a *copy* of it is only a copy: the app keeps using the original.

**How sync decides (OneDrive).** When the app opens or comes back to the front it compares this device with the drive:

- The drive is newer and nothing changed here: the drive copy is loaded.
- Only this device changed, or the drive is empty: this device is uploaded.
- Both changed, or this device has data and has never synced: the app asks which copy to keep. The copy that loses is saved to the drive first as a "kept" copy, so it can still be restored.

**Changes from Claude (OneDrive).** If the app folder has a `claude_changes.json` file, the app applies the changes in it (events, tasks, notes and pay records) with its own rules once the device is in step with the drive and nothing is being edited, after saving a safety copy. Each change is applied once, an edit made in the app wins, and nothing is deleted. See [CLAUDE_CHANGES.md](CLAUDE_CHANGES.md) for the file format and how to undo.

**Yearly spending files (OneDrive).** In the same way the app loads a yearly file named in `claude_spending.json`, once, after a safety copy. See [SPENDING.md](SPENDING.md).

A device never replaces a drive copy it has not seen. The header shows the state: *Backed up 9:41 · auto*, *Backup pending*, *Choose a copy*, *Sign in to sync*, *Offline* or *Backup failed*. Changes made while offline are uploaded when the connection is back.

Limits to know about: backups run only while the app is open and signed in; if it has been closed longer than the sign-in lasts, open it and tap **Reconnect** once. Backups are not encrypted by the app, so protect your Microsoft or Google account with two-step sign-in. Two devices cannot be merged row by row; one copy wins.

### One-time setup

You register the app once with Microsoft and/or Google and paste the resulting ID into Settings → Private cloud backup. An ID like this is public by design and is not a secret. Never put a client *secret* anywhere in this project.

**OneDrive (personal Microsoft account)**

1. Go to <https://entra.microsoft.com> → App registrations → New registration.
2. Supported account types: *Personal Microsoft accounts only*.
3. Redirect URI: platform *Single-page application (SPA)*, value `https://tracker.gowthams.com/oauth.html`.
4. API permissions → Microsoft Graph → Delegated: `Files.ReadWrite.AppFolder` and `offline_access`.
5. Copy the *Application (client) ID*.

**Google Drive**

1. Go to <https://console.cloud.google.com>, create a project and enable the *Google Drive API*.
2. OAuth consent screen: External, add the scope `.../auth/drive.appdata`, and add yourself as a test user.
3. Credentials → Create credentials → OAuth client ID → *Web application*. Authorized JavaScript origin: `https://tracker.gowthams.com`.
4. Copy the *Client ID*.

Then open Settings → Private cloud backup, paste the ID and choose **Connect**. To pre-fill the IDs on every device, put them in `backup-config.js`.

If you host the app at another address, use that address in the steps above. The exact redirect address is shown in Settings.

## Security and privacy

- The website and this repository are public, but they contain only the app's code. Your data is never in the repository.
- Sign-in tokens are kept in this browser only. They are never written into the database, so they are never exported or uploaded.
- All text you enter is shown as text, never run as code. CSV export guards against spreadsheet formulas.
- The app refuses to run inside another site's frame, and the offline cache stores only the app's own files.
- Anyone who can push to this repository can change the code that runs with your drive sign-in. Turn on two-step sign-in for GitHub, protect the `main` branch, and do not add collaborators you do not trust.
- Do not commit exported `.db` or `.csv` files. `.gitignore` already excludes them.

## Data model

Schema version 8 (`PRAGMA user_version = 8`). A version 6 or 7 file gets the new columns when it is opened or imported. Older files are refused and left unchanged; app version 6.0 (see the commit history) is the one that converts version 4 and 5 files. Data in a browser that is still in an older format is set aside, not deleted. A device still running an older app version cannot open a version 8 file until it reloads and updates, which also stops it from saving over the new fields.

| Table | Holds |
|---|---|
| `commitments` | name, category, amount, currency, frequency (`Monthly`, `Yearly`, `One-Time`), `every` (the interval), due day and month, start and end date, method, notes, paused month, archived flag |
| `expense_logs` | actual date, description, category, amount, currency, method, notes, and the linked commitment and due date for payments |
| `events` | title, kind (`Event`, `Task` or `Note`), first date (empty for a note), `repeatUnit` (`None`, `Day`, `Week`, `Month`, `Year`), `repeatEvery`, `endDate` (last day of a repeating series, empty for no end), `doneDate` (the date that was ticked off), notes, `priority` (0 normal, 1 yellow, 2 red) |
| `skips` | commitment and due date marked *not required* |
| `settings` | auto-save, theme, last imported and exported file names |
| `spend_years`, `spend_tx`, `spend_names`, `spend_docs`, `spend_edits` | My spending: the years, their lines, words used on many lines, the lists of the yearly file, and your own changes. Made when the first year is loaded; no other table refers to them, so the schema version stays 8 |

A payment is an `expense_logs` row with a `commitmentId` and a `commitmentDate`. That pair identifies the exact due date it settles.

Validation rules: amounts are numbers above 0 rounded to two decimals; due day is 1–31 and is clamped to shorter months; a one-time commitment needs a due date; a linked payment must point at a real due date of its commitment; repeat intervals are 1–120.

The database is small by design: a few hundred bytes per row, so many years of use stay far below the browser's storage limit. A year of My spending is bigger: about 0.6 MB for 3,000 lines. The browser gives about 5 MB, enough for about five such years; if there is no room, nothing is changed and the app says so. Export and remove an old year then.

## Project layout

| Path | Purpose |
|---|---|
| `index.html` | The app's screens |
| `assets/js/core.js` | Dates, due dates, status, analytics, schema and validation. No screen code, so it also runs in Node |
| `assets/js/app.js` | Screen logic (Alpine.js component) |
| `assets/js/backup.js` | OneDrive and Google Drive backup |
| `assets/js/demo.js` | Sample data for the demo |
| `assets/js/spending-core.js`, `spending-prompt.js` | My spending: tables, checks, totals, plan; the AI prompt and the sample year. No screen code |
| `assets/js/spending.js` | The My spending screen |
| `SPENDING.md` | Format of the yearly file |
| `CLAUDE_CHANGES.md`, `tests/` | Format of the Claude changes inbox, and its tests |
| `backup-config.js` | Optional public client IDs |
| `oauth.html` | Landing page of the OneDrive sign-in window |
| `sw.js`, `manifest.webmanifest`, `assets/icons/` | Offline cache and install-as-app |
| `assets/css/`, `assets/webfonts/` | Compiled Tailwind CSS and Font Awesome icons |
| `assets/js/alpine.min.js`, `chart.umd.js`, `sql-wasm*.js` | Bundled libraries: Alpine.js 3.14.1, Chart.js, sql.js 1.12.0. `alpine.min.js` carries one local change: a guard in `x-for` so a list that was removed in the same update is skipped instead of raising an error |
| `assets/licenses/` | Licences of the bundled libraries |
| `build-css/` | Rebuilds the CSS when new Tailwind classes are used |

## Development

Serve the folder locally, for example `python3 -m http.server 8000`, and open `http://localhost:8000`.

Rebuild the CSS after adding Tailwind classes to `index.html`:

```
cd build-css
npm install
npm run build
```

When releasing, change the version in three places so browsers and installed apps pick up the new files: `appVersion` in `assets/js/app.js`, `VERSION` in `sw.js`, and the `?v=` tags in `index.html`.

`assets/js/core.js` has no screen code and can be loaded in Node together with the bundled sql.js to test date rules or upgrade a database file outside the browser. `node tests/claude-inbox.test.js` checks the Claude changes inbox, `node tests/spending.test.js` checks My spending, `node tests/backup.test.js` checks the cloud backup against a made-up OneDrive with two accounts.

## Recent changes

- **8.4.0** Restore shows the same backups on every device: the app now shows which account a device uses, suggests it at the next sign-in, and asks before it uses another one. New **Switch account** button, plain names in the Restore list, and long lists are read to the end. Safer sync: a save made while a newer copy downloads is kept, a full browser storage is never taken for "in step", two open tabs no longer overwrite each other, the data replaced by a restore is kept as a copy, and restoring an older copy no longer applies Claude's old changes again. Fewer requests to OneDrive and less work on the dashboard. Database format unchanged.
- **8.3.0** My spending: a new tab for one full year of bank and card statements, with a year list, search and filters, balances that go on from December, a plan for the next year, and a ready AI prompt for the next yearly file. Own tables; nothing else in the database changes.
- **8.2.0** Changes from Claude can now also add a payment, change its amount, due date or notes, mark a due date paid (same Expense Log row as "Mark paid") or not required. Pay changes need `"format": 2`, which older apps refuse without using up the changes. Still nothing is deleted. See CLAUDE_CHANGES.md.
- **8.1.0** Changes from Claude: the app applies `claude_changes.json` from the OneDrive app folder with its own rules (add, change, tick or re-open events, tasks and notes; never delete), after a safety copy, once per change, and shows what changed. The app also checks OneDrive every 30 minutes while it stays open. "Kept" copies are now limited to five of each kind. See CLAUDE_CHANGES.md.
- **8.0.1** OneDrive backup also writes `gowtham_tracker_latest.json`, a read-only JSON copy of the same saved data, so tools that cannot open a .db file can read it. The .db backup, restore and sync work exactly as before.
- **8.0** Priority colours (normal, yellow, red) for events, tasks and notes, sorted to the top. New rows start as a task. Fixes: the day now rolls over while the app stays open; a cloud check no longer replaces data under an open editor; "Mark paid" on a commitment that has not started yet skips a first date already paid. Database format 8 (one new column).
- **7.0** Events tab: notes editor, a Note kind without a date, end dates, search and filters, bulk import from CSV. Export of what each tab is showing, and of the dashboard. Reminders on the dashboard. Database format 7 (one new column).
- **6.1** Type any repeat interval in the table as well as the form. Payments made in another month than their due date are explained on the dashboard. The converter for version 4 and 5 files was removed.
- **6.0** New name. Payments every N months or years. Events and tasks repeat every N days, weeks, months or years, and tasks re-open by themselves; event budgets removed. One-tap time window; due dates first on the dashboard; plainer chart wording. Database format 6.
- **5.7** Privacy mask; pay, pause, skip and archive from the dashboard; "not required this time"; demo with sample data; safer cloud sync (a device never replaces a drive copy it has not seen); layout fixes for small and mid-size screens.
- **5.6** Backup status in the header; upload straight after Save.
- **5.5** OneDrive sign-in on open, automatic load of the newer copy.
- **5.4** Private backup to OneDrive and Google Drive; installable, offline app.
- **5.0–5.3** Pause and archive, selection bar, due-date card, per-currency charts, settings page.

The full history is in the commit log.
