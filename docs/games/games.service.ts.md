# File: `backend/src/games/games.service.ts`

## Purpose

This is the core business logic module for games. It fetches schedules and scores from external providers, stores them in MongoDB, enriches them with team data, and exposes query helpers for the frontend.

## Key Features

- **Game import and refresh** — pulls schedule data for leagues and stores it in MongoDB.
- **Live score updates** — updates ongoing games with score and status data
- **Data enrichment** — attaches team names, logos, records and colors (during the playoffs the series label is displayed in priority of the season record, see `_enrichGameWithTeamData()`)
- **Olympic logo enrichment** — derives a missing country flag from the Olympic team code at response time, including for legacy game records whose stored logo is empty
- **Query helpers** — returns upcoming games, results, date-range data and hour-grouped schedules
- **Maintenance logic** — removes duplicates, old games (older than `maxYearBeforeDelete`,
  6 years), preseason games older than `preseasonYearsToKeep` (1 year,
  `recordSeasonType === 1`) and invalid score records, and purges stale
  active games whose final result can no longer be recovered. The duplicate pass in
  `removeDuplicatesAndOlds()` reads active games with a **projected `.lean()` query**
  (`uniqueId`, `league`, `teamSelectedId`, `startTimeUTC`, `homeTeamScore`, `awayTeamScore`)
  instead of full Mongoose documents, so the dedup stays within the 460 MB Render heap.
  `_deleteGamesOfPurgedTeams()` also
  deletes the games referencing teams purged as non-D1 by the last `TeamService.getTeams()` run
  on both normal refreshes and add-missing-only oldies recoveries (pulled via
  `takeLastPurgedNonD1Ids(league)`, which drains only that league's ids): a game is
  deleted when `teamSelectedId`, `homeTeamId` or
  `awayTeamId` matches a purged id, removing both the non-D1 team's own rows and the D1-side twin
  of a D1-vs-D2 fixture.

## Main Responsibilities

### `_resolveTeamColors()` (private)

Resolves a team's display colors for `_enrichGameWithTeamData()`. Stored colors are kept as-is
unless they are the generic placeholder (`#ffffff` on `#000000`) **or degenerate** (`color` equals
`backgroundColor`, e.g. `#000000`/`#000000`, or `#NULL`): in that case `getTeamColors()`
(from `utils/Colors.ts`) borrows the colors of the same university in another college league, or
falls back to the default placeholder. Non-college leagues simply keep the default placeholder, so
already-stored teams display the correct colors without waiting for a re-fetch.

### `_enrichGameWithTeamData()` (private)

Attaches team names, logos, colors and the **displayed** record to every game returned by the
read routes (`findAll`, `findByDate`, `findByDateHour` / `findByDateLeague`, team views…). The
stored document is spread as-is; only the display fields are rewritten.

**Record display priority (read-time only — the persisted records are never modified):**

1. **Playoff series label** (`_playoffSeriesDisplay()`): a game whose stored phase is
   `recordSeasonType === 3` shows `seriesStatus` (e.g. `MIL leads 2-1`), falling back to
   `seriesSummary` (e.g. `NLCS - Game 2` when ESPN leaves the status empty on a finished game)
   **in priority of the season record**, in *both* the home and away record slots. A playoff
   game that carries no series info at all keeps its record. An impossible stored evolution
   (`"MIL wins series 8-0"` — more than 4 wins for one team or more than 7 games in a
   best-of-7) is ignored so the display falls through to the computed/latest status instead
   of showing `"8-0"`.
   - When `seriesStatus` is empty (or impossible), `_playoffSeriesDisplay()` first consults a
     pre-computed evolution for the whole strict series (`_precomputeSeriesStatus()`,
     `_computeSeriesStatus()`): the stored evolution of the **last game** of the series
     (league + season + same two teams, playoffs only) is authoritative — `"MIL wins series
     4-0"` on the clincher, or `"MIL leads 3-0"` / `"Series tied 2-2"` while the series is
     ongoing — and is shown on every game of the series, including oldies. Only when no game
     carries a usable stored status is the evolution recomputed by counting wins from
     completed games (deduplicated, numeric scores). The computed status only applies to
     playoff games (phase 3 or a playoff-shaped label for legacy documents) and falls back
     to `seriesSummary` when no evolution can be deduced.
2. Otherwise the stored `homeTeamRecord` / `awayTeamRecord`, then `team.record` (the live team
   tally), then `''`. During an in-progress season the stored values themselves are kept up to
   date by `_propagateTeamRecordToSeasonGames()` (every game of the season, past and upcoming),
   so the chain normally resolves on the first term with the team's latest tally; a finished
   phase shows its verified final tally (or `0-0-0`), and a brand-new season starts from the
   initial `0-0-0`.

Documents stored before `recordSeasonType` was persisted decide from the label content
(`nonSeriesLabelPattern`): a regular-season note (`Regular Season`, `Game 2 of 3`,
`Doubleheader …`, bare `Game N` — the PWHL mapping labels every game that way) never replaces
the record, while a playoff-shaped label (`ALCS - Game 2`, `NFC Wild Card`, `MIL leads 2-1`)
does. A stored phase ≠ 3 always wins over the label, so a regular-season game can never display
a series string.

The stored series fields themselves are protected on both write paths by the **series-evolution
rule** (`_isSeriesEvolution()` + `seriesEvolutionPattern`): a stored `seriesStatus` that reads as
a series evolution (a team leading — `MIL leads 3-0`, `EDM lead series 3-2` —, the series tied —
`Series tied 2-2` —, or a team having won it — `MIL wins series 4-2`, `Series over`) is only ever
replaced by **another** evolution. A fresh payload that is empty (the team-schedule endpoint used
by the refresh cron carries no `series.summary` at all) or that is a mere round label
(`NLDS - Game 3`) never overwrites it — otherwise the display would fall back from the evolution
to `seriesSummary`. The round label `seriesSummary` itself is only overwritten by a non-empty
fresh value. A stored non-evolution value (e.g. PWHL's `Game 2`) keeps the plain non-empty rule.
This applies in `syncGameWithScore()` (score sync) and in `create()` (schedule refresh upsert).

This restores the historical "series status first, season record otherwise" display for playoff
games (day views, schedule, results) while keeping the phase isolation of the **stored** records
introduced by the record-isolation fix untouched.

### Computed series status for games without stored `seriesStatus`

For playoff games that have no stored `seriesStatus` (e.g. old seasons where ESPN did not
provide `series.summary`, or leagues such as PWHL that never carry it), the service takes
the stored evolution of the **last game** of the strict series (same league, same season,
same two teams, playoffs only) and shows it on every game — the final `"X wins series Y-Z"`
when the series is decided, or `"X leads Y-Z"` / `"Series tied Y-Y"` while it is ongoing.
Only when no game of the series carries a usable stored status is the evolution recomputed
by counting wins:

- **`_seriesKey(game)`** — builds a grouping key `${league}|${season}|${teamA}|${teamB}` with the
  two teams sorted alphabetically, so the key is identical regardless of which team is home or
  away (teams swap sides across a playoff series). Season is derived from `gameDate` (`YYYY`).
- **`_isPlayoffGame(game)`** — true when `recordSeasonType === 3`, or (for legacy documents
  without a phase) when `seriesStatus`/`seriesSummary` carry a non-empty, non-regular-season
  label.
- **`_latestStoredSeriesStatus(seriesGames)`** — sorts the series games by start time and
  returns the last valid stored evolution; a decided series (`wins`/`over`, via
  `_isSeriesDecided()`) found anywhere wins immediately over an earlier `leads`, so a stale
  `"leads 3-0"` never hides the final `"wins 4-0"`. Invalid labels (`"8-0"`, via
  `_isValidSeriesEvolution()`) are skipped. Returns `''` when no game carries a usable
  status.
- **`_parseSeriesScore(value)` / `_isValidSeriesEvolution(value)` / `_mayReplaceSeriesStatus(stored, incoming)`** —
  score helpers: extract the `X-Y` score, reject impossible best-of-7 labels (more than 4
  wins for one team or more than 7 games total, or a `tied` label with unequal scores), and
  decide whether a fresh evolution may replace the stored one (never wiped, only a forward
  move where the total number of games grows or stays equal, so `"leads 3-0"` → `"wins 4-0"`
  is allowed but `"wins 4-0"` → `"leads 3-0"` is not; an invalid stored label self-heals on
  any valid evolution).
- **`_isGameNumberLabel(value)`** — true for a mere game-number / round label (`"Game 3"`,
  `"NLCS - Game 3"`, `"Game 2 of 3"`) that is not an evolution. Such labels only say *which*
  game of the series a document is: they belong in `seriesSummary`, are never stored in
  `seriesStatus`, and can never overwrite a stored evolution (`"MIL leads 3-0"` stays when the
  fresh status is `"Game 3"`; a game-number payload on a game with no status is rerouted to
  the summary, PWHL stays updatable).
- **`_seriesSlotKey(game)`** — fixture slot (league, start time, both teams sorted) used as the
  second dedupe layer in `_computeSeriesStatus()`: two documents with the same teams at the same
  hour count once, even under different ids.
- **`_computeSeriesStatus(seriesGames, currentGame)`** — returns the latest stored evolution
  when one exists, otherwise counts wins per team regardless of home/away side. Dedupe is
  two-layer: same stored row (`uniqueId`) and same fixture slot (`_seriesSlotKey()` — same
  league, same two teams in either order, same start time), so a duplicated fixture (same
  teams at the same hour) only ever counts once. Numeric score comparison, tied/non-numeric
  scores ignored. Returns `X leads Y-Z`, `Series tied Y-Y` or `X wins series Y-Z`. A series is
  considered decided at 4+ wins (covers best-of-7 and best-of-5), or at 3 wins with 5 completed
  games (best-of-5 clincher). Returns `''` when no game has been played, when only one game has
  been played (a single-elimination match falls back to `seriesSummary`), or when the count is
  impossible (> 4 wins for one team or > 7 games — duplicates must never display `"8-0"`).
- **`_precomputeSeriesStatus(games)`** — called before enrichment in every read route
  (`findAll`, `findByDate`, `findRecentFormGames`, `_findEnrichedGamesForDay`). Groups
  playoff games without a (valid) stored status by series key, runs **one DB query per series**
  (strict scope: `league` + season year + both teams + `recordSeasonType: 3`) to fetch all
  its games — current series and oldies alike — and stores the result in
  `_computedSeriesStatusMap` (keyed by `uniqueId`). `_playoffSeriesDisplay()` consults this
  map when `seriesStatus` is empty or invalid.

### `create()`

Creates or updates a game document while preserving important live fields such as status and clock.

**Capacity guard (no-space retry):** the whole body is wrapped in `executeWithCapacityGuard()`.
If MongoDB rejects the write with a "no space left" / disk-full error (`isNoSpaceError()` — error
codes `68`/`14` or matching message patterns), the guard forces a **one-shot purge of the oldest
month** (`handleNoSpaceError()` → `purgeOldestMonthIfNeeded(force = true)`, which bypasses the
1-hour guard and the 60s disk-usage cache) and then **retries the write once** on the freed space.
Because a no-space error is authoritative, if the forced measurement still reports `action: 'none'`
it falls back to a direct `purgeOldestMonth()`. If nothing can be purged or the retry still fails,
the original error is re-thrown. This is the "insert matches but the DB is full" path: the purge is
triggered automatically by the failed insert, no manual step required.

**Anti-wipe rate limit:** a forced purge bypasses the 1-hour guard, so it is additionally floored to
**at most one per minute** (`FORCED_PURGE_MIN_INTERVAL_MS` = 60s, tracked via `lastForcedPurgeAt`).
A no-space error arriving inside that 1-minute window **skips the purge and re-throws** instead of
deleting another month. This prevents a tight insert loop (`getLeagueGames` / `getOldiesGames` call
`create()` repeatedly) whose disk stays full from purging a month on every failed write and wiping
the whole history within seconds.

**Record guard (empty fetched record):** when the game already exists, an incoming empty
`homeTeamRecord` / `awayTeamRecord` (`''` / `null` / `undefined`) is dropped so a refreshed fetch that
carried no record for that team can never wipe a stored one (the oldies "season with no `records`"
case). **Exception — upcoming games** (`startTimeUTC` in the future): the schedule has deliberately
cleared the record of an unstarted fixture so the reader falls back to `team.record`
(`_enrichGameWithTeamData()`), so the clear **is** applied and overwrites a stale `0-0-0` (or pre-game
tally) left by an earlier fetch. Without this exception a scheduled game would never stop showing
`0-0-0`.

**Series guard (playoff evolution — strict scope, forward-only):** a series is only the
playoff games (`recordSeasonType === 3`) between the same two teams in the same season. When
the game already exists, a stored `seriesStatus` that reads as a series evolution
(`_isSeriesEvolution()` — a team leading, the series tied, or a team having won it) is never
wiped and only moves forward (`_mayReplaceSeriesStatus()`): an empty fresh status (the
team-schedule endpoint of the refresh cron carries no `series.summary`), a non-evolution label
(`NLDS - Game 3`), a game-number label (`Game 3`, via `_isGameNumberLabel()`), an impossible
label (`8-0`, via `_isValidSeriesEvolution()`) or a backward
move (`wins 4-0` → `leads 3-0`) is dropped from the DTO. This is what keeps `MIL leads 3-0` on
the stored game when the daily refresh re-upserts it, and what lets it become `MIL wins series
4-0` (but never the reverse). An invalid stored label self-heals on the next valid evolution.
A stored non-evolution status (PWHL's `Game 2`) still accepts any non-empty fresh value, and
`seriesSummary` follows the plain non-empty rule (an empty fresh summary never wipes a stored
one). The same rule applies in `syncGameWithScore()`, and the series propagation writes to
every game of the strict series without ever moving one backwards.

**ESPN fallback (`seriesSummary` → `seriesStatus`):** some ESPN endpoints (notably the
score/schedule feed that carries no `competition.series.summary`) report the current series
evolution only in the round label (`notes[0].headline`, mapped to `seriesSummary`) instead
of `seriesStatus`. `seriesSummary` takes precedence over `seriesStatus` when:
  - `seriesStatus` is empty (ESPN omitted it), or
  - `seriesSummary` carries a MORE ADVANCED evolution (more games played)
    than `seriesStatus` (e.g. ESPN reports `"CLE leads series 2-1"` in
    `seriesStatus` but `"Series tied 2-2"` in `seriesSummary`).
  In both cases `seriesSummary` is promoted to `seriesStatus` so the
  forward-only replacement can run against the stored label. A stored stale
  evolution (e.g. `CLE leads series 2-1`) is therefore replaced by the fetched
  evolution (`Series tied 2-2`) on the next score sync or league refresh.

### `refreshUndecidedPlayoffSeries(limit = 10)`

Finds playoff series (`recordSeasonType: 3`) whose `seriesStatus` has no declared winner
(no "wins"/"over") and corrects them by computing the winner from the stored home/away
scores of every game in the series. Up to `limit` series are picked **at random** (Fisher-Yates
shuffle) so the same ones are not processed on every run.

For each picked series:

1. All games of the series (same league, season year, same two teams in either home/away
   direction) are loaded from MongoDB.
2. Wins are counted per team from `homeTeamScore` / `awayTeamScore`. Games with null scores
   are skipped.
3. The series winner is determined: 4 wins needed for best-of-7 (6+ games played), 3 wins for
   best-of-5 (≤ 5 games played).
4. If a team has clearly won, `seriesStatus` is set to `"{winner} wins series {W}-{L}"` on
   **every game of the series** via `updateMany`, so the whole series displays the correct
   result — including oldies.

Returns `{ updated: number, series: string[] }`.

### `refreshTbdPlayoffGames(league?)`

Finds active playoff games (`recordSeasonType: 3`, `isActive: true`) where either
`homeTeamId`/`awayTeamId` or `homeTeamShort`/`awayTeamShort` contains "TBD" (To Be
Determined, case-insensitive). TBD is used by ESPN when the opponent for a playoff
game is not yet known (e.g. the winner of another series hasn't been decided).

Accepts an optional `league` parameter. When provided, only processes TBD games
for that league. When omitted (cron path), re-fetches each affected league with
`forceUpdate: true` so ESPN can resolve TBD into a real team. When a specific
league is passed (refresh-by-league path), the re-fetch is skipped because
`getLeagueGames()` was already called by the caller.

The `sameResult` guard in `getLeagueGames()` now also compares home/away team IDs,
so a stored TBD that ESPN has since resolved into a real team is rewritten with
the real name, logo, date and venue.

After the refresh, any remaining TBD games are deleted when the playoff series
has started (the opponent already has scored playoff games this season in this
league) **and** the TBD side is not a real team that exists in the team database
(via `teamService.findOne()`). This preserves legitimate college teams
abbreviated "TBD" (e.g. NCCABB-TBD) while removing orphaned placeholders that
will never resolve and would otherwise keep showing a dummy shield with no
logo, date or venue.

Returns `{ updated: number, deleted: number, leagues: string[] }`.

### `getLeagueGames(params)`

Refreshes a specific league’s game data. It:

1. Checks if a refresh is already in progress.
2. Avoids unnecessary refreshes when data is still considered fresh.
3. Fetches the league’s teams and schedules.
4. Stores new or updated games in MongoDB.
5. Removes stale or unlinked team data when necessary.

Refresh logging reports the number of games fetched for each team, the league-wide distinct-game count, and a completion summary of game documents saved/upserted. The per-team schedule logs apply to all league providers, including ESPN and NHL/PWHL adapters.

**Playoff missing-game grace period:**

For a current-season refresh with a successful non-empty fetch, future active games
that are absent from the external source are not deactivated immediately. The first
missing refresh stores `missingSince` and keeps the game active for the 48-hour grace
period. A game still absent after that period is deactivated and the marker is removed.
When the game reappears, it is saved as active again and `missingSince` is cleared.
An empty fetch still causes no deactivation.

**Decided-series short-circuit (grace period bypass):**

The grace period exists for _undecided_ "if necessary" playoff games (a Game 5/6/7 that may
transiently disappear from the source). A future game whose **series is already decided** is a
different case: the game can never be played, because ESPN never creates the event at all for a
decided series (e.g. an NLWC Game 3 after a 2-0 sweep simply does not exist in the feed). Such a
game is therefore deactivated **immediately**, without waiting out the 48-hour window and without
ever writing `missingSince`.

The decision is inferred from the game's `seriesStatus` via `decidedSeriesPattern`
(`(?:win|wins|won)\s+(?:the\s+)?series`, `series (is) over`, `series won`), matching ESPN
`series.summary` values such as `"SD wins series 2-0"`. `seriesStatus` is reliably populated on
future games because `syncGameWithScore()` propagates it to later games of the same matchup. An
empty or absent `seriesStatus` is **not** proof of a decided series, so those games keep the normal
grace period (no false deactivation).

This check runs after the "game is back in the source" test, so a game that reappears is always
confirmed first and never deactivated, even if its stale `seriesStatus` looks decided.

**Crash-safe replace guard (future games:)**

When refreshing a league's current data, upcoming games are **only deactivated AFTER** a successful, non-empty fetch. The previous order (deactivate-all-future-games, then re-write) could leave a league completely empty (all upcoming games marked `isActive:false`) if the server crashed/restarted between the two steps - exactly what happened for MLB and MLS during the data update. Now:

1. The season is fetched and the upcoming games re-inserted with `isActive:true` first.
2. Only stale future games absent from the fresh season get deactivated, matched by `uniqueId`.
3. An empty fetch never triggers a deactivation (guard on `uniqueGames.length > 0`).

Supports the `addMissingOnly` option (used by the **oldies** recovery): when `true`, it never overwrites
already-stored games; it queries the already-present `uniqueId`s, skips them, and inserts only the missing
games that have a complete home **and** away team. It logs added / skipped counts and returns
`{ added, skippedExisting, skippedMissingTeamData }` instead of the games array.

**Validation for oldies recovery (`addMissingOnly: true`):**

- **Team requirement** (strict): Both `homeTeamId`/`homeTeamShort`/`homeTeam` and `awayTeamId`/`awayTeamShort`/`awayTeam` must exist. Games without both teams are skipped.
- **Score requirement** (flexible for past games):
  - **Past games** (startTimeUTC < now): Null scores are allowed. The cron job's `fetchGamesScores()` will fill them later.
  - **Future games** (startTimeUTC ≥ now): Rejected to prevent scheduled games from polluting historical data.
- **Per-game season records**: ESPN-backed schedules keep preseason, regular season, and playoffs
  separate. A **phase that has not started** records the season's initial `0-0-0` on every game
  (past and upcoming alike); an **upcoming** game of a phase already in progress has its per-game
  record cleared so the reader falls back to `team.record`, and the record propagation
  (`_propagateTeamRecordToSeasonGames()`) keeps every current-season game — past and upcoming —
  aligned with the team's latest tally. Completed preseason/regular-season records
  are normalized to that phase's verified final tally, while playoff records remain game-specific.
  Series progression (for example, a team leading 2-0) stays in `seriesSummary` / `seriesStatus` and
  is never written into the **stored** `homeTeamRecord` / `awayTeamRecord` (the read routes may
  still *display* the series label in the record slots — see `_enrichGameWithTeamData()`). Oldies saves/updates use those corrected
  values. PWHL oldies fetches load
  HockeyTech standings once per regular season, with a schedule replay fallback, and apply those
  season-specific records before the same save/update step. These historical per-game records never
  overwrite current `team.record`.
- **Deduplication**: For a `uniqueId` already in the DB:
  - If the `uniqueId` matches, both stored home/away scores equal the fetched ones, the stored `homeTeamRecord` / `awayTeamRecord` already match (or are absent), the stored `seriesStatus` equals the fetched one (or both are empty), **and** the stored `recordSeasonType` matches the fetched phase (or the fetch carries no phase) → **skipped** (not overwritten).
  - If the `uniqueId` exists but the scores differ → treated as a stale/different result and **refreshed**.
  - If the scores match but the **team records** differ (typically a game stored before per-game records existed, i.e. `undefined` vs the fetched `"W-L-T"`) → **refreshed**, which backfills the record on the next oldies run. The comparison converges: once both sides carry the same value the game is skipped again.
  - If the scores and records match but the game has **no stored `recordSeasonType`** while the fetch carries one (a game written before the phase was persisted) → **refreshed**, which backfills the phase so the game becomes visible to the 1-year preseason retention (`recordSeasonType: 1`). A fetch that omits the phase never forces a rewrite, so a provider without it cannot make the same game refresh on every run.
  - Only complete, missing games are created.
- **Historical team records**: before inserting oldies games, missing home/away teams are upserted as inactive team documents using the ESPN team IDs from the game payload. Olympic recovery additionally scans each sport's full season scoreboard first, so countries absent from the current roster are included; existing active records are never overwritten by historical discovery. A current provider roster reactivates a stored team.

**Records backfill at the end of an oldies run (`_backfillSeasonRecords()`):**

After the insert loop, the oldies path sweeps the stored season once more and writes the phase-appropriate
record onto every game whose `homeTeamRecord` / `awayTeamRecord` is still **empty**. It exists because
the insert loop cannot reach every case on its own: a game stored before the per-game records existed
whose freshly fetched season carries no `record` for that team is _skipped_ by the comparison above
(both sides empty), so it would keep an empty record forever.

- Preseason and regular-season tallies are read from the fetched games, which
  `applySeasonFinalRecords()` has already normalized within their own phase. Only tallies **verified
  as complete** by `getSeasonFinals()` (`espnAllData.ts`) are restored: a truncated fetch yields
  intermediate numbers, and writing them would freeze a wrong record on the stored games. Playoff
  records are copied from their own game, never from a later game in the series. Incomplete phase
  tallies are left untouched for a later run. This filter is **not** redundant with
  `applySeasonFinalRecords()` — that pass
  deliberately leaves a truncated team's games holding their own cumulative value, so rebuilding the
  tally without the filter would pick an arbitrary intermediate number. No truncation warning is
  logged here: `applySeasonFinalRecords()` already reported it for the same batch.
- Only games whose stored record is empty are written, so the pass can **only fill gaps, never
  destroy data** — an already-stored record is never overwritten.
- The sweep is restricted to the `uniqueId`s of the current fetch, so a concurrent refresh of the
  current season is never touched.
- Failures are caught and logged (`[Oldies] Could not backfill records for <LEAGUE>:`) and never
  abort the run. The number of updated games is appended to the `[Oldies]` summary line as
  `records backfilled <n>`.

**Record protection in `create()`:** a fetched `homeTeamRecord` / `awayTeamRecord` that is empty
(`''`, `null` or `undefined`) never overwrites a stored one — the same guard already applied to the
scores and to `gameStatus` / `gameClock` / `gamePeriod`. This matters on the oldies path, where a game
refreshed because its **scores** changed would otherwise have its correct records wiped by a season
for which ESPN returns no `record`.

**`dataChangedAt` (staleness tracking):** `updateDate` is rewritten on **every** sync, so it means
"last time we polled the provider", not "last time anything changed" — useless for detecting a feed
that stopped. `syncGameWithScore()` therefore captures the previous `gameClock`, `gamePeriod`, both
scores and the previous `gameStatus` **before** overwriting them, and refreshes `dataChangedAt` only
when one of those values actually differs — or when the field is still missing, so documents created
before it existed are backfilled on their first sync. A provider that keeps answering with the exact
same clock (`"02:00"` frozen) leaves `dataChangedAt` untouched, which is what lets the frontend tell a
genuinely finished game from a live one whose feed went silent (`isLiveFeedStale()` in
`frontend/utils/date.ts`).

**Score stripping for future games (both flows):**

Before `create(game)` is called, scores are nullified for any game whose `startTimeUTC` is in the future. The ESPN/PWHL APIs may return scores for games that haven't started yet; without this guard, scores would be written to the DB and then removed by `fixScoreIssue()` on every `fetchGamesScores()` cycle, creating log spam.

`_resolveStatus()` distinguishes a **temporarily interrupted game** (`DELAYED`/`SUSPENDED`, e.g. a rain delay) from a **true postponement** (`POSTPONED`/`CANCELLED`): an interrupted game resolves to `DELAYED` and stays `isActive` so it remains visible to the frontend with a translated "Match interrompu" status, whereas the existing postponement/cancellation behavior is unchanged.

### `getOldiesGames(yearStr?, leagueParam?, options?)`

Historical recovery over leagues × years. When no `yearStr` is given, it loops from the oldest allowed year up to `currentYear - 1` (oldest → most recent) — the current (in-progress) year is excluded since it is already covered by the normal refresh. An explicit `?year=` (including the current year) still forces that single season. Logs `[Oldies] progress: <pct>% (<done>/<total>) — last: <LEAGUE> <year>` after each step (same pattern as `[getAllGames] progress`), so long recoveries show their advancement. The per-game insertion loop (oldies path, `addMissingOnly: true`) additionally logs `[Oldies] <LEAGUE> (season <year>): insert progress: <pct>% (<processed>/<total>) — added <n>` at 20% milestones + 100%, so the DB insertion phase shows advancement too.

`options.forceCapacityCheck` (default `true`) controls the capacity check performed after **each** league × year step: the value is forwarded to `purgeOldestMonthIfNeeded(force)`, so by default the 1-hour `CHECK_INTERVAL_MS` guard is bypassed and the 60s disk-usage cache invalidated — otherwise only the first step of a long recovery would be checked and the database could reach 100%. When a month is purged during the run, the step logs `[Oldies] Capacity purge after <LEAGUE> <year>: removed <n> games from <year>-<month>.`. A failing capacity check is caught and logged (`[Oldies] Capacity check failed after <LEAGUE> <year>:`) so the recovery loop keeps going. Pass `forceCapacityCheck: false` to restore the throttled behavior.

**Per-step purge rate limit (`lastOldiesForcedPurgeAt`):** the *forced* purge triggered from inside a run is additionally floored to **at most one per `FORCED_PURGE_MIN_INTERVAL_MS` (60s)**. A long recovery has up to ~144 steps; when the disk sits just above the threshold, deleting a month does not immediately reclaim WiredTiger storage (`dataSize` barely moves) while the backfill keeps re-inserting early-season games into the oldest months — so purging on every step would delete the same oldest month over and over and wipe history in a tight loop. Steps inside the cooldown log `[Oldies] Capacity purge throttled after <LEAGUE> <year>: a forced purge ran <n>s ago (next allowed in ~<n>s).` and skip the **delete only** — the step's own fetch still happens. This is independent from the no-space `handleNoSpaceError()` floor (tracked by `lastForcedPurgeAt`), which still applies to `create()` / `update()` writes.

**Overlap guard (`isOldiesRunning`):** only one recovery may run at a time. A second concurrent call logs `[Oldies] Skipping: another history recovery is already in progress.` and returns `{ message: 'History recovery skipped — another recovery is already in progress.', yearsWithAdditions: [] }` **without touching a single league**. The flag is released in a `finally`, so even a throwing run cannot leave it stuck and block every future recovery. The body lives in the private `_runOldiesRecovery()`; `getOldiesGames()` itself is only the guard + delegation.

**Steps are never skipped by an unrelated refresh (`ignoreOtherManualRefresh`):** each step calls `getLeagueGames` with `ignoreOtherManualRefresh: true`, which bypasses the cross-league "another manual refresh is in progress" bail-out. That bail-out is keyed on `manualRefreshInProgress`, and because a single foreign league holding the flag made **every remaining step** of a 144-step run return immediately, a recovery could log 100% and `[Oldies] History data recovery completed!` in about a second having fetched nothing, while still reporting `completed — no new games were added (all years already up to date)`. The bypass is safe because oldies walks the leagues strictly one at a time and only *adds* missing games (`addMissingOnly: true`), so the same-league `isFetchingGames[league]` guard already prevents the only real conflict (two concurrent fetches for one league).

### `_currentSeasonStart()` / `_propagateTeamRecordToSeasonGames()` (private)

Keeps the stored record of **every game of a team's current regular season** (past and upcoming)
aligned with the team's latest tally, so every view displays the current record instead of a
frozen or initial `0-0-0` value.

- `_currentSeasonStart(league)` derives the `YYYY-MM-DD` first day of the current season from the
  static month window of `getLeagueConfig()` (spanning seasons such as NHL Oct-Apr resolve to
  October 1st of the season-start year); an unusable window (unknown league, the `99` off-year
  placeholder) returns `null` and the caller skips the update.
- `_propagateTeamRecordToSeasonGames(league, teamUniqueId, record)` writes the record with a
  single `updateMany`:
  - **when**: only while the league's regular-season window covers today and the playoffs window
    does not (from the playoffs on the phase-2 tally is frozen and playoff records stay
    game-specific). Called from `syncGameWithScore()` (on every fresh team tally) and from
    `refreshCurrentSeasonRecords()` (twice-daily cron — this self-heals stale stored values such
    as a frozen `0-0-0` on the next run);
  - **which games**: `league` + `isActive` + `gameDate >= season start` +
    `recordSeasonType: { $in: [2, null] }` (regular-season phase, also matching documents stored
    before the phase was persisted) + the team on either side;
  - **how**: an aggregation-pipeline `$set` with `$cond` rewrites only the team's own side of
    each game, and an `$expr` guard skips rows whose value already matches, keeping the
    twice-daily bulk run cheap and avoiding useless writes.

  Returns the number of modified games; a write failure is logged
  (`[Records] Could not propagate <record> of <team> …`) and never breaks the caller.

### `refreshCurrentSeasonRecords()`

Refreshes `team.record` (`wins` / `losses` / `ties` / `otLosses`) for every league whose season — **regular season OR playoffs** — covers today, **without saving any fetched game** (its only game writes are the record propagation described above).

To collect the tallies it calls `_fetchUniqueGames(league, undefined, teamRecords, true)` in **records-only mode**: instead of fetching (and discarding) every team's full schedule — which built every game object, deduplicated it and ran `applySeasonFinalRecords()` only to throw it all away, exhausting the 460 MB Render heap — the loop fetches each team's **cumulative record directly**:

1. `getTeamRecord(league, teamId)` (exported from `espnAllData.ts`) reads ESPN's team-detail endpoint, formatted by `_toRecordString()` into the stored `W-L[-T/-O]` string (`otLosses` for hockey, `ties` for soccer/NFL/college, plain `W-L` for NBA/baseball, so a `0` is never appended).
2. When the detail carries no record (e.g. college hockey), it falls back to `getTeamRecordFromSchedule(league, teamId)`.
3. Either failure is logged per team (`[Records] Could not fetch the team <detail|schedule> record for <LEAGUE> <team>:`) and never aborts the loop; a team without any tally is simply skipped.

In this mode no team logo lookup, no game payload, no deduplication map and no `applySeasonFinalRecords()` pass ever run. `getLeagueGames()` and the oldies dry-run still use the full schedule path, even when they pass a `teamRecords` map to collect tallies from the fetched schedules.

Progress/completion visibility is preserved (project rule): each league ends with a per-league summary — `[Records] <LEAGUE>: N/M team record(s) fetched (X via team detail, Y via schedule fallback, Z without record).` — standing in for the per-team fetched-game count and distinct-game summary the full path logs.

The harvested map is written through `TeamService.updateRecords()`. Each fresh tally is then mirrored onto every current-season game of the team (past and upcoming alike) by `_propagateTeamRecordToSeasonGames()` — logged as `[Records] Propagated fresh tallies to N season game(s).` — so stale stored records self-heal on every run. Off-season leagues are skipped **before** any third-party call, so the pass is cheap. A failing league is logged (`[Records] Could not refresh records for <LEAGUE>:`) and does not abort the others. Returns `{ leagues, updatedTeams }`.

Called by the twice-daily `refreshTeamRecordsMorning()` / `refreshTeamRecordsAfternoon()` crons and manually via `POST /games/refresh/records` (API key). The in-progress-season rule differs from `getLeagueGames()`, which skips the write only for **oldies** (`season` given): here the whole point is to refresh the live tally, and no game document is touched.

### `finalizeFinishedSeasonRecords()`

Finalizes the records of any league whose season — regular season **and** playoffs — is over, then resets that league's `team.record` to zero. A league counts as "over" when **no game has started in the last two months** (`SEASON_OVER_MONTHS = 2`), which is the ground truth that nothing is being played anymore (stricter than `isCurrentSeason()` / `isPlayoffsPeriod()`, which only say "today is inside the calendar window"). The newest game per league is a single indexed lookup on `{ league, startTimeUTC }`.

For each finished league it runs two steps, in this order:

1. **Freeze** (`_freezeSeasonRecords()`): each team's verified end-of-season tally (via `getSeasonFinals()`, with the same per-phase isolation as the schedule fetch — preseason / regular season / playoffs kept separate, a playoff series keeps its game-specific tally) is written onto every game of the league that started before the cutoff. Only empty per-game records are filled, so a game that already carries a tally keeps it. This must happen **before** the reset, otherwise a finished game would lose its record.
2. **Reset** (`TeamService.resetLeagueRecords()`): every team's `wins` / `losses` / `ties` / `otLosses` goes back to `0-0-0`.

Together with the upcoming-game behavior of `applySeasonFinalRecords()` (an unstarted game has no per-game record and therefore displays `team.record` via `_enrichGameWithTeamData()`), this means: during a season upcoming games show the live `team.record`; once the season is over and reset, the next season's fixtures start blank again instead of showing the previous season's final tally — and the twice-daily records cron repopulates `team.record` as soon as the new season plays its first game. A failing league is logged and does not abort the others. Returns `{ leagues, gamesUpdated, teamsReset }`.

Run every ~15 days (1st and 16th of the month, 5 AM UTC) by the `finalizeFinishedSeasonRecords()` cron and manually via `POST /games/refresh/finalize-season` (API key). The cron is guarded like the others: it never overlaps a heavy refresh (league rotation / oldies / score recovery) and never overlaps itself (`isFinalizingSeasonRecords`, released in `finally`).

### `getAllGames(forceUpdate, date, leagueList)`

Refreshes all available leagues, optionally scoped to a date or league list. When a
`date` is provided, only leagues whose regular season or playoffs window covers that
date are refreshed (`isCurrentSeason` / `isPlayoffsPeriod`); without a date (e.g. cron
jobs) every league is refreshed all year round regardless of season status.

**Progress logging**: logs the list of leagues to refresh, then for each league logs
`[getAllGames] refreshing <LEAGUE> (<i>/<total>)` before it starts, plus a milestone
line every 20 % (`[getAllGames] progress: 20% (2/10) — last: <LEAGUE>`), and a final
`[getAllGames] done`. If a league blocks mid-refresh, the last line points directly to it.

### `findAll()`

Returns all active games, enriched with team metadata.

### `filterGames({...})`

Builds a filtered game view by league, date range, team selection, and home/away criteria. It also fills placeholder rows for UI display when needed. When a selected team id belongs to an Olympic aggregate, its country/gender identity expands to both sport-specific ids (`OLYMPICS-HOCKEY-*` and `OLYMPICS-BASKETBALL-*`) before querying. The filter therefore keeps the Olympic gender and country but does not restrict the result by sport; empty Olympic sport aliases do not generate placeholder games.

### `getDateRange(leagues?)`

Returns `{ minDate, maxDate }` from the active games aggregate. When a `leagues`
string is provided (comma/space/plus separated, uppercased) the min/max is scoped
to those leagues via `league: { $in }`; otherwise it spans every league. Returns
`{ minDate: null, maxDate: null }` when no active games match.

### `getClosestDates({ leagues, teamSelectedIds, date })`

Returns `{ previousDate, nextDate }` — the closest past and future game dates
(`YYYY-MM-DD`, or `null` when nothing matches). The reference boundary is the
optional `date` (`YYYY-MM-DD`); when omitted, today is used. The flow uses two
dedicated helpers so it is easy to follow:

1. `_buildClosestDatesFilter(leagues, teamSelectedIds)` turns the raw query params
   into a Mongo filter (same conventions as `findByDateHour` for leagues and
   `filterGames` for teams).
2. `_findClosestGameDate(filter, '$max')` — largest `gameDate` strictly **before**
   the boundary (past match).
3. `_findClosestGameDate(filter, '$min')` — smallest `gameDate` **from the
   boundary onwards** (upcoming match).

Both helpers are `private`; only `getClosestDates` is exposed.
Olympic country selections are expanded to the matching hockey and basketball ids before the date lookup, so the history/next-game navigation uses the same team identity as `filterGames`.

### `findRecentFormGames(teamId, before?, limit = 5)`

Backs `GET /games/team/:teamId/form` and the modal's form dots: the team's last finished games,
newest first. Unlike `findResultsByTeam`, it filters on `$or: [{ homeTeamId }, { awayTeamId }]`
rather than `teamSelectedId`, because the latter is produced by whichever upstream feed happened to
create the document and is therefore set on only **one** side of a deduplicated match — filtering on
it returned an incomplete history for the opponent.

- `before` is only applied when it parses as a date, as a strict `startTimeUTC: { $lt: ... }` bound
  (strict so the displayed game itself is never returned). No `before` → the team's most recent games.
- `limit` is clamped to `[1, 20]`, defaulting to 5 when it is missing or non-numeric.
- **Deduplication**: a finished match is stored **twice** — each upstream feed writes its own
  document for the team it was asked about — so the rows are collapsed on
  `` `${homeTeamId}-${awayTeamId}-${startTimeUTC}` `` before the `limit` is applied. `uniqueId`
  cannot be used as that key: it is prefixed with the _selected_ team, so the two copies carry
  `NHL-ANA-401892433` and `NHL-VGK-401892433`. Because the twins would otherwise consume the
  budget, the query **over-fetches** `limit * FORM_DUPLICATE_OVERFETCH` rows and the limit is only
  applied at the very end. Without this, one match filled two dots and pushed a real game out of
  the row — which is also why the dots of two consecutive games could disagree.
- Games missing either score are dropped: only games already played count as a result. The condition
  lives **in the Mongo query** (`homeTeamScore: { $ne: null }`, `awayTeamScore: { $ne: null }`) and
  not in a post-filter, because `limit` is applied by the database: with no `before` bound (an
  upcoming game), a team's most recent games by date are its _scheduled fixtures_, which carry no
  score yet, so a post-filter let them consume the whole budget and returned an empty row. The
  JS-side filter that remains is only belt-and-braces for documents stored with an explicit
  `undefined`. The status is returned untouched so the client stays the single source of truth for
  what counts as finished and for the overtime rule.
- **Indexing**: `homeTeamId` and `awayTeamId` are plain props, so the schema also declares
  `{ isActive: 1, homeTeamId: 1, startTimeUTC: -1 }` and `{ isActive: 1, awayTeamId: 1, startTimeUTC: -1 }`
  (`game.schema.ts`). Without them the `$or` query is a full collection scan on every request.
  The schema also declares `{ isActive: 1, teamSelectedId: 1, recordSeasonType: 1 }`, which serves
  the per-team game counts of `GET /teams?minGames=…` entirely from the index — including the
  preseason exclusion (see `TeamService.countActiveGamesByTeam()`).
  A compound index `{ isActive: 1, league: 1, gameDate: 1, teamSelectedId: 1, startTimeUTC: 1 }`
  is declared on `GameSchema` (`game.schema.ts`) so `filterGames()` with league + date range +
  `teamSelectedId` is served entirely from the index instead of scanning the result set.

### `filterGames()` in-memory optimisation

Before grouping games by day, the fetched results are indexed once in a `Map` keyed by
`gameDate|teamSelectedId` instead of calling `games.filter()` for every (date × team) combination.
This reduces the grouping complexity from O(days × teams × games) to O(games + days × teams).

### `findByTeam()` / `findResultsByTeam()`

Returns upcoming or completed games for a selected team. When no games are found for the
team, the league refresh is only triggered if the league is actually in season (regular
season or playoffs); off-season requests return the legitimately empty result without
hitting third-party APIs — the cron jobs keep data fresh all year round instead.
For Olympic team ids, both methods include the same country's hockey and basketball records
for that gender. If an upcoming Olympic team request triggers a refresh, the service refreshes
the aggregate league (`OLYMPICS-MEN` or `OLYMPICS-WOMEN`) rather than the incomplete `OLYMPICS`
prefix.

### `findResultsByLeague()`

Completed results of a whole league. Without an explicit client bound, `startDate` defaults to `maxYearBeforeDelete` (7) years ago and `maxResults` to 5000, applied oldest-first by the shared `filterGames` query. An explicit `startDate` / `maxResults` overrides either default. A team selection (`findResultsByTeam()`) uses the same defaults: a team plays a few dozen games per season, so no tighter bound applies on either side.

### `findByLeague()` / `findByDate()` / `findByDateHour()` / `findByDateLeague()`

Read-only schedule views used by the frontend tabs. On an empty result (no games for
the requested day/filters) they return `[]` / `{}` / `{ groups: [] }` immediately without
triggering any league refresh — data freshness is the cron jobs' responsibility (daily
per-league refreshes 2 AM–7 AM, monthly `getAllGames`, `checkLeagueGamesAvailability`
every 12 minutes, scores every 10 minutes). Previously, the empty paths of `findByDate` /
`findByDateHour` awaited `getAllGames(false, gameDate, ...)` (and `findAll()` on a
totally empty DB called `getAllGames()` with no date and no league filter), and the
"games found today" paths chained background `getLeagueGames` refreshes via
`refreshChain`; both were removed because they blocked the server (sequential
third-party schedule fetches under the 460 MB heap budget → OOM restarts).

`_findEnrichedGamesForDay(gameDate, leagues?, maxResults?, skip?)` (private) is the shared
query behind the day views:

1. Filter `{ isActive: true }` + `$expr: { $eq: ['$homeTeamId', '$teamSelectedId'] }` — a game
   is stored once per team, so this keeps exactly one row per game.
2. Optional `league: { $in: [...] }` (split on `,` / space / `+`, upper-cased) and `skip` / `limit`.
3. `gameDate` filter:
   - for **today**, the day plus yesterday's games started less than 3 h ago;
   - for **tomorrow** (when the requested date is tomorrow's UTC date **and** it is 23:00+ UTC), today's games that have already started — covers users in timezones ahead of UTC (e.g. France at UTC+1 in winter), whose local date is already the next day in UTC while US games are still in progress. The 23:00 UTC guard ensures that viewing a future date earlier in the evening (e.g. checking Dec 22 at 10 PM UTC) does not surface in-progress games from Dec 21;
   - for any other date, exactly that `gameDate`.
4. Sort by `startTimeUTC` ascending with `uniqueId` ascending as deterministic tie-breaker, then enrich each game (`_enrichGameWithTeamData`) after dropping
   `FINISHED` games older than 12 h (the same 12-hour guard as before).

`findByDateHour` returns the flat array of enriched games sorted by `startTimeUTC` (or `[]` on an
empty day). The frontend groups scheduled games by local hour itself, so the backend no longer
builds 30-minute UTC time-slot buckets.
`findByDateLeague` (added for the **past-day** view) returns the same games grouped by
**league** instead:

```
{ groups: [
    { key: 'MLB', games: [...] },  // leagues in alphabetical order
    { key: 'NBA', games: [...] } ] }
```

- League sections are ordered alphabetically (`localeCompare`; unknown/empty leagues fall back to
  the `OTHER` key, sorted like any other league name).
- Games are ordered from oldest to most recent (`startTimeUTC` ascending, `uniqueId` ascending tie-breaker) inside every section.
- There is **no favorites section**: favorite-team games stay only in their league section and the
  frontend star FAVORITES chip filters them client-side (the route takes no `favoriteTeams` param).

All the grouping and ordering happen server-side, so the client renders
the payload as-is (it only applies its own league/team/favorites/bookmarks chips filters).

### `fetchGamesScores()`

Runs a recovery cycle that tries to fetch missing or stale scores for recent games from ESPN or PWHL sources.

It updates scores, `gameStatus`, series info and the **team** records (`TeamService.updateRecord()`,
which keeps `team.record` — the most recent win/loss/draw tally — up to date). For a completed
historical PWHL season, the score provider supplies final season records; those are persisted on the
game without overwriting the team's current `record`. Current/in-progress games without a supplied
season record continue to update `team.record`, and their game responses use that current record as
the fallback in `_enrichGameWithTeamData()`.

**End-of-cycle cleanup**, in order: `fixScoreIssue()` → `removeOldGamesWithoutScore()` (started > 72h
ago with a null score) → `removeStaleUnresolvedGames()`.

### `removeStaleUnresolvedGames(maxAgeDays = 90)`

Purges **stuck** games: still `isActive: true`, started more than `maxAgeDays` ago
(`staleGameMaxAgeDays`, default 90), whose `gameStatus` is not terminal, **and which have no score
at all** (`homeTeamScore: null && awayTeamScore: null`). Without that last condition, a real
historical game imported with a non-normalized `gameStatus` would be deleted even though its result
was known. The terminal check is applied twice: in the Mongo `$nin: TERMINAL_GAME_STATUSES` filter,
and again in memory through `isTerminalGameStatus()` so a legacy record carrying a differently
cased or suffixed value (`"final"`, `"FINAL AET"`) is still spared. Skipped games are logged as
`[fetchGamesScores] Skipped N old game(s) carrying a score or a decided status: they are not stuck
games.`

### `fetchGamesForLiveScoreUpdate(hours = 0)`

Selects the games the cycle re-scores: `isActive: true`, started between `now - staleGameMaxAgeDays`
and `now - hours` (default `0`, so every game that has already started is included immediately instead
of waiting 2 hours), with a non-terminal (or missing) `gameStatus`. The lower bound is deliberate: it
bounds the scan to ~90 days of games so the cycle cannot grow without limit (unbounded scans had
caused heap OOM → restarts → boot recovery → repeat), and it lets `removeStaleUnresolvedGames()`
catch up between cycles.

⚠️ Consequence: a game **older than 90 days is never re-scored** by this cycle, even when its result
is still retrievable from the source. Such a game can only be resolved by the schedule/oldies import
path, which is why the status normalization in `espnAllData.ts` matters for it.

### `fetchLiveScores(gameIds)`

Fetches live score updates for a specific list of game IDs.

### `syncRecentGames()`

Backfills games from recent dates to keep the database current.

### `findUsedTeamIds()` (new)

Returns the union of `teamSelectedId` + `homeTeamId` + `awayTeamId` over all
`isActive: true` games. Used by the stale-teams purge so a team still
referenced by any active game is never deleted (e.g. off-season leagues).

### `purgeStaleTeamsWithoutGames()` (new)

Collects `findUsedTeamIds()` then delegates to
`TeamService.purgeStaleTeamsWithoutGames()`. Exposed manually via
`POST /games/teams/purge-stale` (API key) and run weekly by
`CronService.purgeStaleTeams()` (Sunday 04:11 UTC, after a teams refresh).

### `checkLeagueGamesAvailability()`

Performs availability checks and triggers a refresh if a league appears to have too few upcoming games.

### `purgeOldestMonthIfNeeded(force = false)`

**Capacity-based purge strategy**: Monitors disk usage and, when storage is at or above 97%, deletes **only the oldest
month of games** — a single, one-shot deletion per call.
**Behavior:**

- Runs every hour (via `monitorDiskCapacity` cron `0 */1 * * *`), manual via `POST /games/capacity/check`
- Calculates disk usage via MongoDB `dbStats` with `$collStats` fallback
- Returns `{ action: 'none' | 'purged', diskUsage, purgedYear?, purgedMonth?, deletedCount?, remainingYears? }`
- Caches last check to avoid excessive I/O (1-hour interval minimum between checks, bypassed with `force: true`)
- `force: true` also invalidates the 60s `getDiskUsage()` cache so each retry re-measures real usage

**Data Preservation:**

- Only triggers when disk usage ≥ 97% (`DISK_USAGE_THRESHOLD = 0.97`)
- Deletes **exactly one month per call** (the oldest one, e.g. `2016-09`) — never loops over years or months
- Repeated calls (hourly cron / manual endpoint) gradually free space, one month at a time
- ⚠️ **Regression fixed**: the previous implementation deleted whole years in a `for` loop and re-checked the disk
  after each deletion — but `getDiskUsage()` serves a 60-second cached value, so the loop condition never became
  false and the entire database could be wiped. The loop has been removed.

**Protected Data:**

- No arbitrary "after N years" deletion — only deletes when capacity requires it
- All years remain queryable via `findAll()`, `filterGames()`, `findByLeague()` until purged

### `getDiskUsage()` (private)

Calculates MongoDB disk usage via `dbStats` command with `$collStats` fallback.

**Production Hardening:**

- **Type-safe Mongoose access**: Uses `this.gameModel.db.db` (official Mongoose API) instead of unsafe `as any` casts
- **In-memory caching**: 60-second TTL cache (`DISK_USAGE_CACHE_TTL_MS`) prevents `dbStats` spam on frequent calls
- **Accurate size calculation**: Prioritizes `totalSize` for shared clusters (M0/M2/M5), falls back to `storageSize + indexSize` for dedicated clusters (M10+)
- **Percentage capping**: Clamped to max 1.0 (100%) to prevent misleading metrics
- **Critical threshold alerting**: Logs `console.warn` when usage exceeds 85% (before the 97% purge trigger)
- **Graceful degradation**: Returns last cached value on transient errors, ensuring continuity

**Returns:** `{ usedMB: number, totalMB: number, percentage: number }`

## Data Flow

1. The service receives a request from the controller.
2. It selects the appropriate source provider (ESPN, hockey data, etc.).
3. It normalizes and saves data into the `Game` model.
4. The frontend can then query the enriched game payloads.

## Capacity Management

- **Disk monitoring**: Automatic every hour (cron job)
- **Manual trigger**: `POST /games/capacity/check` (requires API key) — check + purge the oldest month if needed
- **Read-only status**: `GET /games/capacity/status` (requires API key) — same diagnostics as the check, but **without performing any deletion**; returns `diskUsage`, per-year breakdown (`years[]`), `teamCount`, `gameCount`, `threshold`, and `actionNeeded`.
- **Auto-purge on full-DB writes**: `create()` / `update()` go through `executeWithCapacityGuard()`. A MongoDB \"no space left\" error (code `68`/`14`) triggers a forced one-shot purge of the oldest month followed by a single retry of the write. This path is **rate-limited to one forced purge per minute** (`FORCED_PURGE_MIN_INTERVAL_MS` = 60s): between purges the no-space error is re-thrown so a stuck-full disk cannot cascade a month-by-month wipe.
- **Performance**: `getDiskUsage()` results are cached in-memory for 60 seconds to reduce load on the MongoDB cluster.
