# File: `backend/src/cronJob/cronJob.service.ts`

## Purpose

Runs all scheduled background jobs for refreshing teams, games, scores, and team records, cleaning up stale data, and monitoring MongoDB disk capacity.

## Key Features

- Schedules a single score recovery run 30 seconds after server startup (no full-league import at startup, to avoid memory spikes)
- Walks through all leagues one at a time via a 3-minute rotation cron (`refreshLeaguesOneByOne()`)
- Refreshes live scores and checks league game availability on staggered intervals
- Refreshes in-season team records twice daily (Pacific time) and finalizes finished seasons every ~15 days (UTC)
- Runs weekly games cleanup and stale-team purge (Sunday 04:11 UTC)
- Prunes refresh timestamp history daily (09:06 UTC)
- Monitors disk usage every hour and purges only the oldest month when capacity reaches 97%

## Concurrency & Reentrancy Guards

- `isHeavyRefreshRunning` (getter) is `true` while `isRotatingLeagueInProgress || isFetchingOldiesInProgress`. It does **not** include `gameService.isScoreRecoveryRunning`.
- Jobs guarded by `isHeavyRefreshRunning`: `fetchAndApplyScores()`, `checkLeagueGamesAvailability()`, `refreshTeamRecordsMorning()`, `refreshTeamRecordsAfternoon()`, and `finalizeFinishedSeasonRecords()`.
- `fetchAndApplyScores()` checks the `America/New_York` window (`11:00–03:59`) **first** (clearing any stale pending flag outside that window). When blocked by `isRotatingLeagueInProgress`, it sets `isScoreRefreshPending = true` instead of dropping the tick.
- `refreshLeaguesOneByOne()` checks `this.gameService.isScoreRecoveryRunning` (postponing without consuming the slot), `this.isRotatingLeagueInProgress` (skipping the tick), and `this.isScoreRefreshPending` (yielding the tick to `fetchAndApplyScores()` without consuming the slot). When a rotating league finishes (`finally`), any `isScoreRefreshPending` tick runs immediately — keeping zero overlap while preventing score-refresh starvation.
- `getOldGames()` uses `isFetchingOldiesInProgress`; `refreshTeamRecords*()` use `isRefreshingTeamRecords`; `finalizeFinishedSeasonRecords()` uses `isFinalizingSeasonRecords` (all released in `finally`).
- `updateTeams()`, `updateAllGames()`, `pruneRefreshTimestamps()`, `purgeStaleTeams()`, and `monitorDiskCapacity()` have **no** `isHeavyRefreshRunning` guard.

## Scheduled Jobs

Jobs without an explicit `timeZone` option run in the **server's local timezone**.

| Job | Schedule / Cron | Timezone | Guards | Purpose |
| --- | --- | --- | --- | --- |
| `onModuleInit()` → `fetchGamesScoresAtStartup()` | Once at startup (+30 s `setTimeout`) | — | Delegated to `fetchGamesScores()` | Initial score recovery; schedule imports are left to `refreshLeaguesOneByOne()` |
| `updateTeams()` | Monthly, 1st at 10:32 (`32 10 1 * *`) | Server TZ | None | Calls `TeamService.getTeams()` to refresh all teams |
| `updateAllGames()` | Monthly, 1st at 11:11 (`11 11 1 * *`) | Server TZ | None | Calls `GameService.getAllGames()` for a full league refresh |
| `pruneRefreshTimestamps()` | Daily at 09:06 (`6 9 * * *`) | `UTC` | None | Calls `RefreshTimestampService.pruneOldTimestamps()` (keeps the 40 newest records) |
| `refreshLeaguesOneByOne()` | Every 3 min (`*/3 * * * *`), suspended 04:00–10:59 NY | Server TZ (guard uses `America/New_York`) | `isScoreRecoveryRunning`, `isRotatingLeagueInProgress` | Refreshes ONE league per tick through the `League` enum, frequency-gated by `seasonUtils.needRefresh()` |
| `fetchAndApplyScores()` | Every 10 min at `:02` (`2-59/10 * * * *`), active 11:00–03:59 NY | Server TZ (guard uses `America/New_York`) | `isHeavyRefreshRunning` | Calls `GameService.fetchGamesScores()` and logs update count. *Note: `:12` and `:42` collide with `*/3`, handled by `isHeavyRefreshRunning`.* |
| `getOldGames()` | Daily at 12:00 (`0 12 * * *`) | Server TZ | `isFetchingOldiesInProgress` | Recovers one random league × one random past year (`[currentYear - maxYearBeforeDelete .. currentYear - 1]`), then refreshes up to 10 undecided playoff series and TBD playoff games |
| `checkLeagueGamesAvailability()` | Every 12 min at `:07` (`7-59/12 * * * *`), active 00:00–10:59 LA | Server TZ (guard uses `America/Los_Angeles`) | `isHeavyRefreshRunning` | Calls `GameService.checkLeagueGamesAvailability()`. Minutes `:07, :19, :31, :43, :55` never collide with `*/3` or `2-59/10` |
| `refreshTeamRecordsMorning()` | Daily at 03:00 (`0 3 * * *`) | `America/Los_Angeles` (= 06:00 NY year-round) | `isHeavyRefreshRunning`, `isRefreshingTeamRecords` | Refreshes `team.record` for in-season leagues (regular season or playoffs) via `runTeamRecordsRefresh('3AM-PT')` |
| `refreshTeamRecordsAfternoon()` | Daily at 09:00 (`0 9 * * *`) | `America/Los_Angeles` (= 12:00 NY year-round) | `isHeavyRefreshRunning`, `isRefreshingTeamRecords` | Midday safety net via `runTeamRecordsRefresh('9AM-PT')` so a skipped/failed morning run is caught the same U.S. day |
| `finalizeFinishedSeasonRecords()` | 1st & 16th of month at 05:00 (`0 5 1,16 * *`) | `UTC` | `isHeavyRefreshRunning`, `isFinalizingSeasonRecords` | Freezes end-of-season records onto games and resets `team.record` to zero for leagues with no game started in 2 months |
| `purgeStaleTeams()` | Weekly, Sunday at 04:11 (`11 4 * * 0`) | `UTC` | None | Runs `removeDuplicatesAndOlds()` (fail-soft), refreshes teams via `getTeams()`, then runs `purgeStaleTeamsWithoutGames()` |
| `monitorDiskCapacity()` | Every hour at `:00` (`0 */1 * * *`) | Server TZ | None | Calls `GameService.purgeOldestMonthIfNeeded()` (single-shot purge of the oldest month when disk usage reaches 97%) |

## Job Details

### `pruneRefreshTimestamps()`

Runs daily at **09:06 UTC** (`6 9 * * *`, `timeZone: 'UTC'`). `RefreshTimestampService.pruneOldTimestamps()` keeps the 40 newest records across all leagues and refresh types (`manual`, `auto`, and `recovery`) and deletes any older records. Errors are logged without interrupting other jobs.

### `refreshLeaguesOneByOne()`

Replaces the former six fixed daily per-league crons:

- Ticks every 3 minutes (`*/3 * * * *`), but returns immediately when `America/New_York` hour is in `[4, 11)`.
- Excludes logo-only minor college leagues (`LOGO_ONLY_LEAGUES`: `NAIA`, `NCAAD2`, `NCAAD3`, `NCCAA`, `USCAA`, `NJCAA`) because their games and teams are not stored in MongoDB.
- Resets `rotatingLeagueCursor = 0` and `rotatingLeaguesDone = false` when the NY calendar date (`dayKey`) changes (or after a server restart).
- If `gameService.isScoreRecoveryRunning` is `true`, the tick is postponed **without consuming the slot**.
- If `isScoreRefreshPending` is `true`, yields the tick to `fetchAndApplyScores()` **without consuming the slot** (and also flushes any pending score refresh right after a rotating league finishes in `finally`).
- Once all stored entries of `League` have been walked for the day, ticks are no-ops until the next NY day.
- Consumes the slot (`rotatingLeagueCursor += 1`) **before** awaiting, so a slow fetch never double-runs the same league.
- Queries active games for the next 7 days (falling back to the latest 2 active games if none exist) and calls `seasonUtils.needRefresh(league, ...)`:
  - Playoffs: every day
  - Regular season: every 3 days
  - Off-season: every 7 days
  - On query/check error, defaults to `needsRefresh = true`
- Calls `gameService.getLeagueGames({ league, skipCascade: false })`.

### `getOldGames()`

Runs daily at **12:00** (server TZ, `0 12 * * *`):

1. Picks one random `League` and one random year in `[currentYear - maxYearBeforeDelete .. currentYear - 1]` (`maxYearBeforeDelete = 7`).
2. Calls `gameService.getSeasonStatus(randomLeague, randomYear)` (dry-run comparison). Calls `getOldiesGames(randomYear.toString(), randomLeague)` if `status.isCurrentSeason` is `true` or `status.complete` is `false`; skips otherwise.
3. Calls `gameService.refreshUndecidedPlayoffSeries(10)` to resolve up to 10 random playoff series without a declared winner.
4. Calls `gameService.refreshTbdPlayoffGames()` to re-fetch leagues with `TBD` playoff placeholders and delete orphaned `TBD` games.

### `refreshTeamRecordsMorning()` / `refreshTeamRecordsAfternoon()`

Both delegate to `runTeamRecordsRefresh(slot)`:

- `refreshTeamRecordsMorning()` — `0 3 * * *` (`timeZone: 'America/Los_Angeles'`) = **03:00 AM Pacific / 06:00 AM New York** year-round (both U.S. coasts observe DST on the same dates).
- `refreshTeamRecordsAfternoon()` — `0 9 * * *` (`timeZone: 'America/Los_Angeles'`) = **09:00 AM Pacific / 12:00 PM New York** year-round.

Calls `GameService.refreshCurrentSeasonRecords()`, which keeps only leagues where `isCurrentSeason()` or `isPlayoffsPeriod()` covers today, refreshes team records without persisting games, and propagates updated tallies onto current-season games via `_propagateTeamRecordToSeasonGames()`.

**Manual trigger:** `POST /games/refresh/records` (API key).

### `finalizeFinishedSeasonRecords()`

Runs on the **1st and 16th of each month at 05:00 UTC** (`0 5 1,16 * *`, `timeZone: 'UTC'`). Delegates to `GameService.finalizeFinishedSeasonRecords()` for any league with no game started in 2 months:

1. Freezes each team's end-of-season tally onto games missing one (`_freezeSeasonRecords()`).
2. Resets every team's `team.record` to `0-0-0` (`TeamService.resetLeagueRecords()`).

**Manual trigger:** `POST /games/refresh/finalize-season` (API key).

### `purgeStaleTeams()`

Runs every **Sunday at 04:11 UTC** (`11 4 * * 0`, `timeZone: 'UTC'`):

1. Runs `GameService.removeDuplicatesAndOlds()` (games older than `maxYearBeforeDelete` = 7 years, preseason games older than `preseasonYearsToKeep` = 1 year, and duplicates). **Fail-soft**: errors are logged and do not block step 2.
2. Runs `TeamService.getTeams()` so `updateDate` is refreshed for still-listed teams.
3. Runs `GameService.purgeStaleTeamsWithoutGames()` to delete teams stale for more than 2 months with no active game.

### `monitorDiskCapacity()`

Runs **every hour** (`0 */1 * * *`, server TZ). Calls `GameService.purgeOldestMonthIfNeeded()` (single-shot purge of the oldest month when storage reaches 97%) and logs the action and remaining years or current usage percentage.

**Manual trigger:**

```bash
curl -X POST http://localhost:3000/games/capacity/check \
  -H "x-api-key: YOUR_API_KEY"
```

## Data Flow

1. Nest's scheduler triggers each job according to its cron expression and optional `timeZone`.
2. Concurrency flags guard heavy refresh jobs from overlapping.
3. Each job delegates to `TeamService`, `GameService`, or `RefreshTimestampService` and logs progress/errors without crashing the scheduler.
