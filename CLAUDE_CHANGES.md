# Claude changes inbox

Lets Claude (or another tool that can write to the OneDrive app folder) change events, tasks and notes **through the app**, so the data always follows the app's own rules. Nobody edits the database file directly.

## How it works

1. Claude writes `claude_changes.json` in the OneDrive app folder (`Apps/<app name>`, next to `gowtham_tracker_latest.db`).
2. When the app opens, comes back to the front, or every 30 minutes while it stays open, it first syncs with OneDrive as usual. Only when this device and OneDrive are in step, and nothing is being edited (no open form, no unsaved edits, no unsaved new row, no "choose a copy" question), it reads the file.
3. If the file has changes the app has not handled yet, it first saves a safety copy of the current data to OneDrive as `gowtham_tracker_kept_claude_<date>_<time>.db` (shown in Settings → Restore…). If that copy cannot be saved, nothing is applied and it tries again next time.
4. Each change is checked with the same rules as the app's own forms. Good changes are applied in **one** database transaction, together with the list of change ids it has handled. If anything goes wrong in the database, the whole batch is undone.
5. The app saves on the device and backs up as usual (`.db` and `.json`), shows a note at the top ("N changes from Claude applied", with the list), and writes `claude_changes_result.json` with what happened.

Every change is handled **once**: applied, or skipped with a reason. The handled ids are stored inside the database (setting `claudeInbox`, last 1000 ids), so they travel with the backup and another device never applies them again. Leaving old changes in the file is harmless, but Claude should remove them once the result file shows them.

Nothing is deleted in this version, and only the `events` table can be changed. Pay data (`commitments`, `expense_logs`, `skips`) and settings are in the read-only JSON copy for reading, but the inbox cannot add or change them. Other files in the drive are never touched by name except these two.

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

Whole file (if any rule fails, nothing in the file is applied and the error is written to the result file):

- UTF-8 JSON object, at most 256 KB, `"format": 1`, `"changes"` a list of at most 200 objects.
- Every change has an `id`: 1 to 64 characters from `A-Z a-z 0-9 . _ : -`, unique in the file. Use a new id for every new change; never reuse one.

Each change (a change that breaks a rule is skipped with a reason; the others still apply):

| Key | Meaning |
|---|---|
| `id` | Unique id (see above) |
| `op` | `add`, `update`, `done` (tick a task) or `undone` (re-open a task) |
| `table` | Must be `"events"` |
| `rowId` | The row's `id` (not for `add`) |
| `expect` | Not for `add`, required otherwise. Field values as Claude last read them; must include `title`. If any differs now, the change is skipped: **an edit made in the app wins**. May also check `doneDate`. |
| `fields` | For `add` and `update` only. Allowed: `title`, `kind` (`Event`, `Task`, `Note`), `eventDate` (`YYYY-MM-DD`), `repeatUnit` (`None`, `Day`, `Week`, `Month`, `Year`), `repeatEvery` (whole number), `endDate` (`YYYY-MM-DD` or `""`), `notes` (text, max 5000), `priority` (0 normal, 1 yellow, 2 red). Numbers must be JSON numbers. |
| `why` | Optional text for people. Ignored. |

Rules, the same as in the app: a title is required (max 200); a task or event needs a valid date; a note has no date (dates are cleared); an end date must be on or after the date; `repeatUnit: "None"` clears the interval and end date. `add` is skipped when the same kind, title, date and repeat already exist (the CSV import's duplicate rule). `add` starts with: `kind` Task, no repeat, priority 0. `done` works like ticking the task in the app: a repeating task is done for its current date and comes back on its next date. `done` / `undone` work on tasks only and take no `fields`. Any other key in a change makes it skipped.

## `claude_changes_result.json` (written by the app)

```json
{
  "app": "Tracker", "appVersion": "8.1.0", "at": "2026-12-19T05:12:03.120Z", "file": "claude_changes.json",
  "fileError": "",
  "thisRun": [
    { "id": "2026-12-19-01", "op": "add", "status": "applied", "rowId": 41, "title": "Book CISSP exam", "at": "..." },
    { "id": "2026-12-19-02", "op": "update", "status": "skipped", "reason": "the row was changed in the app since Claude read it (\"eventDate\" is different now)", "rowId": 37, "title": "...", "at": "..." }
  ],
  "recent": [ "... the last 300 results, newest first ..." ]
}
```

`fileError` is set when the whole file was rejected (it is written once per version of the file). The result file is written only when something new happened, so its `at` shows the last time the app acted on the inbox.

## Undo

- One batch: Settings → Restore… → the `gowtham_tracker_kept_claude_…` copy from just before it (the newest 5 of these are kept).
- Turn the feature off: delete `claude_changes.json` from the OneDrive folder. With no file the app does nothing.
- Remove the feature: revert the 8.1.0 commit.

Tests: `node tests/claude-inbox.test.js`.
