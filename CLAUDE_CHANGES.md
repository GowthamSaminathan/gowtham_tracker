# Claude changes inbox

Lets Claude (or another tool that can write to the OneDrive app folder) change events, tasks, notes and pay records **through the app**, so the data always follows the app's own rules. Nobody edits the database file directly.

## How it works

1. Claude writes `claude_changes.json` in the OneDrive app folder (`Apps/<app name>`, next to `gowtham_tracker_latest.db`).
2. When the app opens, comes back to the front, or every 30 minutes while it stays open, it first syncs with OneDrive as usual. Only when this device and OneDrive are in step, and nothing is being edited (no open form, no unsaved edits, no unsaved new row, no "choose a copy" question), it reads the file.
3. If the file has changes the app has not handled yet, it first saves a safety copy of the current data to OneDrive as `gowtham_tracker_kept_claude_<date>_<time>.db` (shown in Settings → Restore…). If that copy cannot be saved, nothing is applied and it tries again next time.
4. Each change is checked with the same rules as the app's own forms. Good changes are applied in **one** database transaction, together with the list of change ids it has handled. If anything goes wrong in the database, the whole batch is undone.
5. The app saves on the device and backs up as usual (`.db` and `.json`), shows a note at the top ("N changes from Claude applied", with the list), and writes `claude_changes_result.json` with what happened.

Every change is handled **once**: applied, or skipped with a reason. The handled ids are stored inside the database (setting `claudeInbox`, last 1000 ids), so they travel with the backup and another device never applies them again. Leaving old changes in the file is harmless, but Claude should remove them once the result file shows them.

Nothing is ever deleted. The inbox can change the `events` table and, since 8.2.0, pay records (`commitments`, plus the `expense_logs` row or `skips` row that "Mark paid" and "Not required" add). Settings are never changed. Other files in the drive are never touched by name except these two.

## `claude_changes.json`

```json
{
  "format": 1,
  "changes": [
    { "id": "2026-12-19-01", "op": "add", "table": "events",
      "fields": { "title": "Book CISSP exam", "kind": "Task", "eventDate": "2027-01-04", "priority": 1, "notes": "Mar 13 or 14" },
      "why": "optional note for people, ignored by the app" },
    { "id": "2026-12-19-02", "op": "update", "table": "events", "rowId": 37,
      "expect": { "title": "Xtrail duplicate Key", "eventDate": "2026-12-19" },
      "fields": { "eventDate": "2026-12-21" } },
    { "id": "2026-12-19-03", "op": "done", "table": "events", "rowId": 5, "expect": { "title": "Check ICICI NRE account status" } },
    { "id": "2026-12-19-04", "op": "undone", "table": "events", "rowId": 5, "expect": { "title": "Check ICICI NRE account status" } }
  ]
}
```

### Pay changes (format 2, app 8.2.0 or later)

```json
{
  "format": 2,
  "changes": [
    { "id": "2026-12-20-01", "op": "add", "table": "commitments",
      "fields": { "name": "Car insurance", "category": "Insurance", "amount": 1450, "currency": "AED", "frequency": "Yearly", "dueDay": 15, "dueMonth": 3, "startDate": "2027-01-01" } },
    { "id": "2026-12-20-02", "op": "update", "table": "commitments", "rowId": 12, "expect": { "name": "DEWA", "amount": 400 }, "fields": { "amount": 450 } },
    { "id": "2026-12-20-03", "op": "paid", "table": "commitments", "rowId": 12, "date": "2026-12-05", "expect": { "name": "DEWA" }, "fields": { "actualDate": "2026-12-06" } },
    { "id": "2026-12-20-04", "op": "skip", "table": "commitments", "rowId": 7, "date": "2026-12-10", "expect": { "name": "Gym" } }
  ]
}
```

A file with any pay change must say `"format": 2`. An app older than 8.2.0 then rejects the whole file without marking any id as handled, so nothing is lost: a newer app applies it later. Events work the same in format 1 and 2.

| `op` | What it does |
|---|---|
| `add` | Adds a payment (commitment). `fields`: `name`, `category`, `amount` (number above 0), `currency` (3 capital letters, like `AED`), `frequency` (`Monthly`, `Yearly`, `One-Time`), `every`, `dueDay`, `dueMonth` (whole numbers or `null`), `startDate`, `endDate` (`YYYY-MM-DD` or `""`; for One-Time the end date is the due date), `method`, `notes`. Same checks as the app's form. Skipped if a payment with the same name, amount, currency, frequency, interval, due day / month, start and end already exists. |
| `update` | Changes only `amount`, `dueDay`, `dueMonth`, `endDate` or `notes`. Skipped if a date that is already paid or marked not required would stop being a due date (change that in the app). |
| `paid` | Adds the same Expense Log row as "Mark paid" for one due date. `date` is the due date; without it the app picks the same date as "Mark paid" (oldest missed, else this month's, else the next). Optional `fields`: `actualDate` (not in the future, default today), `amount` (default the payment's amount), `method`, `notes`. Skipped if that date is already paid or is not a due date. |
| `skip` | Marks one due date "not required this time", like the app. `date` is required; no `fields`. Skipped if the date is already paid or skipped. |

For `update`, `paid` and `skip`, `expect` is required and must include `name`; it may also check `category`, `amount`, `currency`, `frequency`, `every`, `dueDay`, `dueMonth`, `startDate`, `endDate`, `method`, `notes`, `pausedMonth`, `archived`. As for events, **an edit made in the app wins**. A payment in the archive, or one with invalid fields, is skipped (fix it in the app). Paying or skipping the paused month's date resumes the payment, as in the app. There is no way to un-pay, un-skip or delete through the inbox; do that in the app.

Whole file (if any rule fails, nothing in the file is applied and the error is written to the result file):

- UTF-8 JSON object, at most 256 KB, `"format": 1` or `2` (2 is required for pay changes), `"changes"` a list of at most 200 objects.
- Every change has an `id`: 1 to 64 characters from `A-Z a-z 0-9 . _ : -`, unique in the file. Use a new id for every new change; never reuse one.

Each change (a change that breaks a rule is skipped with a reason; the others still apply):

| Key | Meaning |
|---|---|
| `id` | Unique id (see above) |
| `op` | Events: `add`, `update`, `done` (tick a task) or `undone` (re-open a task). Pay: see above. |
| `table` | `"events"`, or `"commitments"` for pay |
| `rowId` | The row's `id` (not for `add`) |
| `date` | Pay `paid` / `skip` only: the due date to settle |
| `expect` | Not for `add`, required otherwise. Field values as Claude last read them; must include `title`. If any differs now, the change is skipped: **an edit made in the app wins**. May also check `doneDate`. |
| `fields` | For `add` and `update` only. Allowed: `title`, `kind` (`Event`, `Task`, `Note`), `eventDate` (`YYYY-MM-DD`), `repeatUnit` (`None`, `Day`, `Week`, `Month`, `Year`), `repeatEvery` (whole number), `endDate` (`YYYY-MM-DD` or `""`), `notes` (text, max 5000), `priority` (0 normal, 1 yellow, 2 red). Numbers must be JSON numbers. |
| `why` | Optional text for people. Ignored. |

Rules, the same as in the app: a title is required (max 200); a task or event needs a valid date; a note has no date (dates are cleared); an end date must be on or after the date; `repeatUnit: "None"` clears the interval and end date. `add` is skipped when the same kind, title, date and repeat already exist (the CSV import's duplicate rule). `add` starts with: `kind` Task, no repeat, priority 0. `done` works like ticking the task in the app: a repeating task is done for its current date and comes back on its next date. `done` / `undone` work on tasks only and take no `fields`. Any other key in a change makes it skipped.

## `claude_changes_result.json` (written by the app)

```json
{
  "app": "Tracker", "appVersion": "8.2.0", "at": "2026-12-19T05:12:03.120Z", "file": "claude_changes.json",
  "fileError": "",
  "thisRun": [
    { "id": "2026-12-19-01", "op": "add", "status": "applied", "rowId": 41, "title": "Book CISSP exam", "at": "..." },
    { "id": "2026-12-20-03", "op": "paid", "status": "applied", "rowId": 12, "title": "DEWA", "date": "2026-12-05", "at": "..." },
    { "id": "2026-12-19-02", "op": "update", "status": "skipped", "reason": "the row was changed in the app since Claude read it (\"eventDate\" is different now)", "rowId": 37, "title": "...", "at": "..." }
  ],
  "recent": [ "... the last 300 results, newest first ..." ]
}
```

`fileError` is set when the whole file was rejected (it is written once per version of the file). The result file is written only when something new happened, so its `at` shows the last time the app acted on the inbox.

## Undo

- One batch: Settings → Restore… → the `gowtham_tracker_kept_claude_…` copy from just before it (the newest 5 of these are kept). Changes that were already handled stay handled, so they are not applied again after the restore.
- Turn the feature off: delete `claude_changes.json` from the OneDrive folder. With no file the app does nothing.
- One pay change: undo it in the app (Mark pending, Undo skip, or edit the payment).
- Remove the feature: revert the 8.2.0 commit (pay changes) or the 8.1.0 commit (the whole inbox).

Tests: `node tests/claude-inbox.test.js`.
