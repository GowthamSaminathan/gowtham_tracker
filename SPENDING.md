# Yearly spending file

One JSON file holds one year of bank and card statements for the **Spending** tab. An AI chat makes it with the prompt from **Spending → AI prompt**. Never put such a file in this repository: it is private (`.gitignore` excludes `claude_spending*.json`).

## Loading

- **By hand:** Spending → Load file.
- **From OneDrive:** put `claude_spending_<year>.json` in the app folder and name it in `claude_spending.json`:

```json
{ "format": 1, "loads": [ { "id": "spending-2026-1", "year": 2026, "file": "claude_spending_2026.json" } ] }
```

The app looks at this list after it has synced with OneDrive and only when nothing is being edited. It saves a safety copy first (`gowtham_tracker_kept_claude_…`), checks the file, loads it, backs up, and writes `claude_spending_result.json`. Every `id` is used once; use a new `id` to load again. A file that is not there yet is tried again later.

Loading replaces that year. Changes made in the app (categories, answers, plan numbers) are kept and applied again. If a file breaks a rule, or the browser has no space, nothing is changed.

## Format

| Key | Meaning |
|---|---|
| `format`, `version` | `"tracker-spending"`, `1` |
| `year`, `title`, `created` | The year (number), a title, the day the file was made |
| `currency` | The main currency, such as `AED` |
| `rates`, `rateNote` | How much of another currency is 1 of the main one: `{ "INR": 25.5 }`. Needed for every other currency in the file |
| `covers` | `from`, `to`, `note`: what is in the file and what is missing |
| `transactions` | All lines, see below. Required |
| `tally` | One row for each account and month: `account`, `kind` (`bank` or `card`), `month` (`YYYY-MM`), `period`, `currency`, `lines`, `opening`, `in`, `out`, `closing`, `note`. For a card the balance is money owed |
| `files`, `transfers`, `repeating`, `fees`, `ledger`, `notices`, `questions`, `changes` | Lists for the matching parts of the screen. Optional |
| `plan` | Next year: `id`, `group`, `name`, `amount` (one month), `note`, and `months` (12 numbers) when it is paid in some months only. Rows in the group `Income` have `person` |
| `bigBills`, `start`, `flow` | Big dated bills, where the next year starts (`carry: true` = part of the money that goes into January), and where all money went |
| `rules` | The owner's rules in plain sentences. They go into the next prompt |
| `edits` | Only in files exported by the app: changes made in the app |

A line: `date`, `person`, `account`, `type`, `merchant`, `category`, `text`, `out`, `in`, `currency`, `budget` (plan id), `oneTime`, `question`, `source`. `type` is one of `Spending`, `Money in`, `My own transfer`, `Family and friends`, `Investment`, `Instalment plan`, `Loan received`. A refund is a `Spending` line with the amount in `in`.

## Checks in the app

A file is refused when a line has a wrong date, amount, type or currency, or a list has the wrong form. After loading, **Balances → Checks** shows if

- opening + in − out = closing for every row of the tally,
- each month starts with the closing of the month before,
- all lines of an account together explain the change from its first opening to its last closing,
- every account starts with what was left in December of the year before, if that year is loaded.

Tests: `node tests/spending.test.js`.
