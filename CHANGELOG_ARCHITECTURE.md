# Backend Architecture & Recent Changes

> **📚 Per-file documentation:** For AI-readable documentation of backend modules, see the [docs](./docs/) directory. Each file has a matching Markdown explanation of its purpose, key features, responsibilities and data flow.

## Removed: NHL adapter and fallback from `HockeyData` (ESPN-only NHL data)

Removed all NHL fetching code from `HockeyData` and the NHL `HockeyData` fallback from `TeamService.getTeams()`. Previously, when `getESPNTeams(League.NHL)` returned `[]` (e.g. Akamai 403 block), `TeamService` fell back to `HockeyData.getNHLTeams()`, storing NHL 3-letter codes (`LAK`, `TBL`, ...) as `team.id`. Those IDs broke subsequent ESPN schedule fetches (`HTTP 400 Bad request for team with value: LAK`). NHL teams and schedules now come exclusively from ESPN.

- **`backend/src/utils/fetchData/hockeyData.ts`** — removed `getNHLTeams()`, `getNHLStandings()`, `getNHLStandingsForDate()`, `getNHLGameType()`, `applyNHLHistoricalRecords()`, `getNHLTeamschedule()`, the NHL branch of `getHockeySchedule()` / `fetchGamesData()`, and NHL imports (`NHLGameAPI`, `TeamNHL`, `League.NHL`). Preserved all PWHL logic and observability logs.
- **`backend/src/teams/teams.service.ts`** — removed both NHL `HockeyData.getNHLTeams()` fallback branches in `getTeams()`.
- **`backend/docs/utils/fetchData/hockeyData.ts.md`** — removed the NHL historical records section and updated Purpose / HTTP client / Team Colors sections to PWHL-only.
- **`backend/src/utils/fetchData/hockeyData.spec.ts`** — removed the obsolete `applyNHLHistoricalRecords` test.

## Fixed: Score refresh starvation, 2-hour start delay, and premature 3-hour `FINISHED` cutoff

Live scores stopped updating in early evening (~19:00 FR / 13:00 NY) and early morning (~06:00 FR / 00:00 NY) due to three compounding issues: `refreshLeaguesOneByOne()` resetting at midnight NY (and resuming after the 4–11 AM NY suspension) and starving `fetchAndApplyScores()` via `isHeavyRefreshRunning`, `fetchGamesForLiveScoreUpdate(2)` ignoring games started less than 2 hours ago, and `getESPNScores()` forcing games older than 3 hours to `FINISHED`.

- **`backend/src/utils/fetchData/espnAllData.ts`** — removed the `threeHoursAgo` / `startedLongAgo` auto-final heuristic in `getESPNScores()` (both scoreboard and detail paths), so a game is marked `isFinal` / `FINISHED` only when ESPN reports completion.
- **`backend/src/games/games.service.ts`** — changed `fetchGamesForLiveScoreUpdate()` default and `fetchGamesScores()` call from `hours = 2` to `hours = 0`, so active non-terminal games are refreshed as soon as they start.
- **`backend/src/utils/enum.ts` & `backend/src/teams/teams.service.ts`** — exported shared `LOGO_ONLY_LEAGUES` (`NAIA`, `NCAAD2`, `NCAAD3`, `NCCAA`, `USCAA`, `NJCAA`) and reused it in `TeamService`.
- **`backend/src/utils/utils.ts`** — guarded `needRefresh()` against empty bucket arrays (`games[firstkey]?.[0]`) so empty results return `true` instead of throwing a `TypeError`.
- **`backend/src/cronJob/cronJob.service.ts`** — excluded `LOGO_ONLY_LEAGUES` from `refreshLeaguesOneByOne()`, moved the NY-hour check in `fetchAndApplyScores()` ahead of `isHeavyRefreshRunning`, and added `isScoreRefreshPending` so a score tick skipped during league rotation runs right after the active league finishes (or on the next rotation tick without consuming a slot), preventing starvation while preserving zero overlap.
- **Tests & Docs** — added unit tests in `espnAllData.spec.ts`, `utils.spec.ts`, `cronJob.service.spec.ts`, and `games.service.spec.ts`; updated `cronJob.service.ts.md`, `games.service.ts.md`, `utils.ts.md`, and `espnAllData.ts.md`.

## Fixed: ESPN schedule crawl rate-limit resilience, error diagnostics, and early abort

Large college league refreshes (such as `WNCAAB` with ~360 D1 teams × 3 `seasontype` requests) triggered cascading schedule failures whose real HTTP cause was hidden behind a generic `ESPN returned no complete schedule data` error, while `getTeamsSchedule()` kept hammering ESPN for every remaining team even after the refresh was already doomed to abort.

- **`backend/src/utils/fetchData/espnAllData.ts`**:
  - Extracted `fetchJsonWithDetails()` behind `fetchJsonOrNull()` (preserving `fetchJsonOrNull()`'s return contract and throttled `[ESPN] Skipping …` warning) to expose `errorReason` (HTTP status, status text, content-type, body preview), `status`, and `retryable`.
  - Expanded `ESPN_RETRYABLE_STATUSES` to include `502`, `503`, and `504` alongside `403` and `429`, and increased linear retry backoff from `500 * (attempt + 1)` ms to `1000 * (attempt + 1)` ms (still honouring `Retry-After` and capped at 15 s).
  - Updated `fetchESPNTeamScheduleEvents()` and the scoreboard path in `getEachTeamSchedule()` to include the HTTP failure reason (and explicit `payload missing events array` message) and attach `httpStatus` / `retryable` metadata to thrown errors.
  - Reduced `getD1ScheduleTeamIds()` concurrency from `4` to `2`, raised `ESPN_TEAM_BATCH_DELAY_MS` from `120` ms to `300` ms, added `ESPN_SEASON_TYPE_DELAY_MS` (`100` ms) between `seasontype` calls, and added `ESPN_RATE_LIMIT_COOLDOWN_MS` (`2000` ms) before the next batch after any retryable failure.
  - Added an early-abort threshold (`ESPN_MAX_CONSECUTIVE_TEAM_FAILURES = 5`) in `getTeamsSchedule()` so consecutive failures stop the remaining teams immediately while keeping per-team logs, reporting processed and skipped-after-abort counts in the league summary, and surfacing the first failure's message in the thrown error.
- **`backend/src/utils/fetchData/espnAllData.spec.ts`** — added unit tests covering `503` retry, HTTP error details in `fetchESPNTeamScheduleEvents()`, missing `events` array message, and early abort after consecutive failures in `getTeamsSchedule()`.
- **`backend/docs/utils/fetchData/espnAllData.ts.md`** — documented `fetchJsonWithDetails()`, expanded retryable statuses, updated pacing constants, and early-abort behavior.

## Fixed: Restrict generated team/logo/color file writes to local development

Ensured `TeamService` never attempts to write `UniversityLogos.ts` / `.tsx`, `ColorsTeam.ts` / `.tsx`, `Teams.tsx`, or `Leagues.tsx` outside `NODE_ENV === 'development'`.

- **`backend/src/teams/teams.service.ts`**:
  - Guarded the `mergeMinorLeagueLogos()` call inside `getTeams()` with `process.env.NODE_ENV === 'development'`.
  - Added internal `if (process.env.NODE_ENV !== 'development') return;` guards at the top of both `mergeMinorLeagueLogos()` and `generateLeaguesTeamsAndColorsFiles()` as defense in depth.
- **`backend/src/teams/tests/teams.service.spec.ts`** — updated `generateLeaguesTeamsAndColorsFiles` test to run with `NODE_ENV = 'development'`, and added tests verifying both methods write only in development and perform no writes in production.
- **`backend/docs/teams/teams.service.ts.md`** and **`backend/docs/utils/UniversityLogos.ts.md`** — documented the local-only `NODE_ENV === 'development'` guard.

## Fixed: Cron expressions in `CronService` matching their intended schedules

Corrected four 5-field cron expressions where minutes/hours had been placed in the day-of-month/month fields:

- **`backend/src/cronJob/cronJob.service.ts`**:
  - `updateTeams()`: `'32 0 10 * *'` → `'32 10 1 * *'` (1st of every month at 10:32 AM)
  - `updateAllGames()`: `'0 1 11 11 *'` → `'11 11 1 * *'` (1st of every month at 11:11 AM)
  - `pruneRefreshTimestamps()`: `'0 9 06 * *'` → `'6 9 * * *'` (daily at 09:06 AM UTC)
  - `purgeStaleTeams()`: `'0 4 11 * 0'` → `'11 4 * * 0'` with `{ timeZone: 'UTC' }` (weekly on Sunday at 04:11 AM UTC)
  - `refreshTeamRecordsMorning()`: `'0 6 * * *'` → `'0 3 * * *'` with `{ timeZone: 'America/Los_Angeles' }` (daily at 03:00 AM LA / 06:00 AM NY)
  - `refreshTeamRecordsAfternoon()`: `'0 15 * * *'` → `'0 9 * * *'` with `{ timeZone: 'America/Los_Angeles' }` (daily at 09:00 AM LA / 12:00 PM NY)
  - `finalizeFinishedSeasonRecords()`: added explicit `{ timeZone: 'UTC' }` to `'0 5 1,16 * *'`
- **`backend/docs/cronJob/cronJob.service.ts.md`** — fully rewritten to match all 12 `@Cron()` schedules, explicit vs. server timezones, `isHeavyRefreshRunning` scope, reentrancy guards, `refreshLeaguesOneByOne()` frequency gating (`seasonUtils.needRefresh()`), `getOldGames()` (`12:00`, `maxYearBeforeDelete = 7`), and `purgeStaleTeams()` fail-soft order.
- **`backend/docs/games/games.service.ts.md`** — updated `CronService.purgeStaleTeams()` schedule reference to Sunday 04:11 UTC.
- **`backend/src/cronJob/cronJob.service.ts`** — aligned stale inline comments (`waiting for the next NY day reset`, `11:00–04:00 NY`, `maxYearBeforeDelete` 7 years, removed outdated rotation-offset claim on `fetchAndApplyScores()`).

## Changed: `GET /games/hour/:gameDate` now returns a flat game array

Removed the redundant 30-minute UTC time-slot grouping from `GameService.findByDateHour()`. The frontend immediately flattened the response with `Object.values(...).flat()` and regrouped scheduled games by local hour via `groupGamesByHour()`.

- **`backend/src/games/games.service.ts`** — `findByDateHour()` now returns the flat enriched array from `_findEnrichedGamesForDay()` (or `[]` on an empty day). `_findEnrichedGamesForDay()` and `findByDateLeague()` now break `startTimeUTC` ties by `uniqueId` ascending (matching MongoDB lexicographical order) for deterministic game ordering.
- **`backend/src/games/tests/games.service.spec.ts`** and **`backend/src/games/tests/games.controller.spec.ts`** — updated expectations from `{}` / `{ '19:00': mockGames }` to `[]` / `mockGames`, updated sort expectation to `{ startTimeUTC: 1, uniqueId: 1 }`, and added a tie-breaker test for `findByDateLeague`.
- **`backend/docs/games/games.service.ts.md`** and **`backend/docs/games/games.controller.ts.md`** — updated documentation to reflect the flat array response and deterministic `uniqueId` tie-breaker.

## Added: Minor college league logo support (NAIA, NCAA D2, NCCAA) — logos only, no MongoDB storage

Teams from lower-division college leagues (NAIA, NCAA D2, NCCAA) now have their logos collected and merged into `UniversityLogos.ts` / `UniversityLogos.tsx` during `POST /teams/refresh`, **without being stored in MongoDB**. This ensures their logos display correctly in the UI while keeping the database clean of non-D1 teams.

- **`backend/src/utils/enum.ts`** — added `NAIA`, `NCAAD2`, `NCCAA` to the `League` enum so they are iterated during `getTeams()`.
- **`backend/src/teams/teams.service.ts`** — `getTeams()` skips MongoDB storage for minor-league teams (`continue` in `MINOR_LEAGUES` set) but collects their logos into `minorLeagueLogos`; new `mergeMinorLeagueLogos()` writes them to both `UniversityLogos` files (additive-only).
- **`backend/src/teams/teams.service.ts`** — `mergeLogosContent()` safety: **never overwrites an existing non-empty logo value**, preventing a lower-division logo from replacing a Division 1 logo that shares the same abbreviation.
- **`backend/src/teams/tests/teams.service.spec.ts`** — updated logo merge tests to cover the no-overwrite safety rule and new-key addition.
- **`backend/docs/utils/UniversityLogos.ts.md`** — new documentation file for the logo fallback map.
- **`backend/docs/teams/teams.service.ts.md`** — documented minor-league handling, `mergeMinorLeagueLogos()`, and logo safety rule.
- **`updateLeagues.js`** — filters out minor-league teams from Teams.tsx and merges their logos into `UniversityLogos.tsx`.

## Added: `gameEndType` persistence for OT/SO/AET/PEN/extra-inning games across all sports

Finished games that went beyond regulation now persist a dedicated optional `gameEndType` field
(`"OT"`, `"2OT"`, `"SO"`, `"AET"`, `"PEN"`, `"11 INN"`, etc.) separately from `gameStatus`,
preserving `gameStatus: "FINISHED"` and `TERMINAL_GAME_STATUSES` checks across every sport.

- **`backend/src/utils/gameStatus.ts`** — added `resolveGameEndType()` with prioritized status
  candidate matching (distinguishing `OT`, multi-OT, `SO`, `AET`, `PEN`, and baseball extra innings
  `> 9`) plus an unambiguous per-league regulation period fallback when `isFinal` is true.
- **`backend/src/utils/gameStatus.spec.ts`** — unit tests covering multi-sport status parsing,
  candidate precedence, live/shortened-game rejection, and period fallbacks.
- **`backend/src/games/schemas/game.schema.ts`**, **`backend/src/games/dto/create-game.dto.ts`**,
  **`backend/src/utils/interface/game.ts`** — added optional `gameEndType` (and `gamePeriod` on DTO
  and interface).
- **`backend/src/utils/fetchData/espnAllData.ts`** — populated `gameEndType` in
  `getEachTeamSchedule()`, `getESPNScores()` (detail and scoreboard paths), and `getESPNGameScore()`
  using `[shortDetail, detail, name]`; also persisted `gamePeriod` in `getEachTeamSchedule()`.
- **`backend/src/utils/fetchData/hockeyData.ts`** — populated `gameEndType` (distinguishing `OT`,
  multi-OT, and `SO`) in `getNHLTeamschedule()` (from `periodDescriptor`), `getPWHLTeamschedule()`,
  and `getPWHLScores()` (from `shootout` / `overtime` flags and `game_status` fallback).
- **`backend/src/games/games.service.ts`** — protected `gameEndType` in `create()`, resolved and
  saved it in `syncGameWithScore()` (tracking it for `dataChangedAt`), included it in oldies
  `sameResult` deduplication so historical games backfill it, and selected it in
  `findRecentFormGames()`.
- **`backend/docs/utils/gameStatus.ts.md`** — documented `resolveGameEndType()`.

## Fixed: US in-progress games missing for users ahead of UTC (midnight–1 AM local time)

A user whose local date is ahead of UTC (e.g. France at UTC+1 in winter) opened the schedule for their local day while it was still the previous day in UTC. The day views (`GET /games/date/:gameDate` and `GET /games/league-day/:gameDate`) filtered strictly on `gameDate === requestedDate`, where `today`/`tomorrow` were computed with `toISOString()` (UTC). So at 00:00–01:00 French time (23:00–00:00 UTC) the backend returned only the next UTC day's games and omitted US games still in progress (6–7 PM EST = 23:00–00:00 UTC).

- **`backend/src/games/games.service.ts`** — `findByDate()` and `_findEnrichedGamesForDay()` now also return today's UTC games that started within the last 3 h when the requested date is tomorrow's UTC date **and** it is 23:00+ UTC (so viewing a future date earlier in the evening does not surface in-progress games from the current UTC day).
- **`backend/docs/games/games.service.ts.md`** — documented the `gameDate` filter behaviour including the new tomorrow clause.

## Added: Local dev `USE_LOCAL_DATA` toggle for MongoDB connection

In local development (`NODE_ENV === 'development'`), setting `USE_LOCAL_DATA=true` in `backend/.env`
switches the Mongoose connection to `DATABASE_URI_LOCAL` (defaulting to `mongodb://localhost:27017/sportSchedule`,
with optional `DATABASE_NAME_LOCAL`, `DATABASE_USER_LOCAL`, and `DATABASE_PASS_LOCAL` overrides
falling back to `DATABASE_NAME`, `DATABASE_USER`, and `DATABASE_PASS`). When `USE_LOCAL_DATA` is
absent or `false` — and always outside `development` — the backend connects to `DATABASE_URI`, keeping
deployed environments unchanged.

- **`backend/src/app.module.ts`** — switched `MongooseModule` to `forRootAsync` with `resolveDatabaseConfig(configService)`.
- **`backend/src/app.module.spec.ts`** — unit tests covering absent/`false` `USE_LOCAL_DATA`, `USE_LOCAL_DATA=true`, `*_LOCAL` overrides, and non-development ignoring `USE_LOCAL_DATA`.
- **`backend/docs/app.module.ts.md`** — documented `resolveDatabaseConfig` and `USE_LOCAL_DATA`.

## Fixed: Olympic country deduplication for GET /teams/league/:league

The endpoint `GET /teams/league/:league` returned raw sport-specific entries for Olympic leagues (e.g. `OLYMPICS-HOCKEY-MEN-CAN` and `OLYMPICS-BASKETBALL-MEN-CAN`), causing countries with both hockey and basketball teams to be returned twice. The endpoint now applies `dedupOlympicTeams` (matching `GET /teams`), unifying country delegations into single `OLYMPICS-{GENDER}-{COUNTRY}` entries for both `OLYMPICS-MEN` and `OLYMPICS-WOMEN`. In addition, `TeamService.findOne` now resolves unified Olympic IDs to a representative team if queried directly.

- **`backend/src/teams/teams.controller.ts`** — wrap `findByLeague` response with `dedupOlympicTeams`.
- **`backend/src/teams/teams.service.ts`** — add unified Olympic ID resolution in `findOne`.
- **`backend/src/teams/tests/teams.controller.spec.ts`** — test suite covering Olympic delegation deduplication for both men and women.
- **`backend/docs/teams/teams.controller.ts.md`** — update endpoint documentation.

## Fixed: regular MLB refresh fetched records but no games

The normal league refresh passed a `teamRecords` map to `_fetchUniqueGames()`
to collect standings while importing games. The helper also used that map as
the switch for its lightweight records-only path, so the refresh fetched team
records, built no schedule, and reported zero games. Records-only mode is now an
explicit argument used only by `refreshCurrentSeasonRecords()`; regular refreshes
continue through the full schedule path while collecting records.

- **`backend/src/games/games.service.ts`** — separate the records-only flag from
  the optional map and preserve full schedule fetching in `getLeagueGames()`.
- **`backend/src/games/tests/games.service.spec.ts`** — cover both call modes.
- **`backend/docs/games/games.service.ts.md`** — clarify how callers select the
  lightweight records-only path.

## Updated: NestJS 12 and Render Node.js runtime

The backend dependencies are being aligned on NestJS 12. Its schematics require
Node.js 22.22.3 or Node.js 24.15.0+, so the Render backend runtime is pinned to
Node.js 24.15.0 using `.node-version` and the `engines.node` range. `.nvmrc`
now pins local nvm users to the same runtime; Node.js 22.2.0 is too old for the
Nest CLI's Angular schematics and can fail while loading `magic-string`.

- **`backend/.node-version`** — pins Render to Node.js 24.15.0.
- **`backend/.nvmrc`** — lets local nvm users select Node.js 24.15.0.
- **`backend/Dockerfile`** — uses the same pinned Node.js runtime.
- **`backend/package.json`** — upgrades runtime, CLI, testing and compiler packages
  to NestJS 12 / TypeScript 6 and restricts supported runtime versions to Node 24.
- **`backend/tsconfig.build.json`** and error handling — explicitly configure the
  TypeScript 6 source root and safely handle caught `unknown` values.
- **`backend/package.json`** and the Jest launcher — explicitly load Node and
  Jest types and run tests as ESM to load NestJS 12's native ESM packages.
- **`backend/test/jest-setup.ts`** — restores the `jest` global expected by the
  existing ESM test suites; matching backend documentation is added.
- **Season helper usage and tests** — route calls through a shared mutable helper
  object so native ESM tests can replace behavior without mutating module exports.
- **`backend/README.md`** — documents the Render service-root requirement.

## Fixed: Render deployment exceeded the 512 MB memory limit

Render's logs showed `npm run build` succeeding but `npm run start` failing before
opening a port. The start script previously invoked `nest start`, recompiling the
TypeScript application at runtime with an uncapped heap. It now runs the compiled
`dist/main.js` directly with a 370 MB heap cap. The build script has the same cap.
The deployment also ran a full all-league recovery two minutes after startup; that
job is removed, with regular schedule refreshes left to the existing one-league rotation.

- **`backend/package.json`** — build uses the Nest CLI under a 370 MB heap; production
  start runs compiled output under the same cap instead of compiling again.
- **`backend/src/cronJob/cronJob.service.ts`** — removed the delayed full startup recovery.
- **`backend/src/games/games.service.ts`** and
  **`backend/src/games/refresh-timestamps.service.ts`** — removed helpers used only by
  the deleted startup recovery; existing recovery timestamp records remain compatible.
- **`backend/README.md`** and cron docs — describe the production start and incremental
  schedule refresh behavior.

## Fixed: Render startup ran out of memory during full schedule recovery

Render's logs showed the build completing successfully, followed by an out-of-memory
failure about two minutes after `npm run start`. This matched the delayed startup
recovery that fetched every in-season league in one process. Startup now performs only
the initial score fetch; schedule refreshes are handled by the existing one-league-at-a-time
rotation cron.

- **`backend/src/cronJob/cronJob.service.ts`** — removed the delayed full `getAllGames()`
  startup recovery.
- **`backend/src/games/games.service.ts`** and
  **`backend/src/games/refresh-timestamps.service.ts`** — removed helpers used only by
  the deleted startup recovery; existing recovery timestamp records remain compatible.
- **`backend/src/cronJob/tests/cronJob.service.spec.ts`** — verifies startup does not launch
  the full league refresh.

## Added: daily refresh timestamp retention

A daily cron at 03:00 UTC keeps the 40 newest `RefreshTimestamp` records across all leagues
and refresh types, deleting only entries beyond that limit.

- **`backend/src/games/refresh-timestamps.service.ts`** — added `pruneOldTimestamps()`,
  which selects records after the latest 40 and deletes those IDs.
- **`backend/src/cronJob/cronJob.service.ts`** — added the daily
  `pruneRefreshTimestamps()` job with explicit success and error logging.
- **`backend/src/cronJob/cronJob.module.ts`** — imports `RefreshTimestampModule` for the
  cron service dependency.
- **Tests and documentation** — cover the retention boundary and cron delegation.



## Changed: `refreshLeaguesOneByOne()` cron — every 3 minutes, suspended 4 AM–11 AM NY

The league rotation cron now ticks every **3 minutes** (instead of 10) but is **suspended between 4 AM and 11 AM New York** (`America/New_York`). Ticks inside that window are no-ops, keeping the rotation off the peak morning window while still running frequently outside of it.

### Changes

- **`backend/src/cronJob/cronJob.service.ts`** — `@Cron('*/3 * * * *')` (was `*/10`); the time-window guard inverted from `nyHour < 4 || nyHour >= 11` (run 4–11 AM) to `nyHour >= 4 && nyHour < 12` (skip 4 AM–noon). JSDoc updated.
- **`backend/docs/cronJob/cronJob.service.ts.md`** — cron table row updated to reflect the new schedule and suspension window.



## Fixed: TBD (To Be Determined) playoff placeholders never resolved

Playoff games where ESPN returns "TBD" as one of the teams (the opponent is not yet known,
e.g. the winner of another series) were never updated: once stored with TBD, the match kept
showing the placeholder shield, no team logo, and no date/venue even after ESPN resolved the
real team.

Root cause: the `sameResult` dedup guard in `getLeagueGames()` compared only scores, per-game
records, series status and season phase — **not** the team IDs. When ESPN later re-fetched the
same game with a real team but identical (null) scores, `sameResult` was `true` and `create()`
was skipped, so the TBD placeholder persisted forever.

- **`backend/src/games/games.service.ts`**:
  - `existingResults` projection and Map type now include `homeTeamId`, `awayTeamId`,
    `homeTeamShort`, `awayTeamShort`.
  - `sameResult` now also compares home/away team IDs, so a stored TBD that ESPN has resolved
    into a real team is rewritten through `create()` with the real name, logo, date and venue.
  - New public method `refreshTbdPlayoffGames(league?)`: finds active playoff games
    (`recordSeasonType: 3`) with TBD as home or away team. Accepts an optional `league`
    parameter: when omitted (cron path), re-fetches each affected league with
    `forceUpdate: true`; when provided (refresh-by-league path), skips the re-fetch
    because `getLeagueGames()` was already called by the caller. Then deletes any
    remaining TBD games when the playoff series has started (the opponent already has
    scored playoff games this season in this league) **and** the TBD side is not a real
    team that exists in the team database. This preserves legitimate college teams
    abbreviated "TBD" (e.g. NCCABB-TBD) while removing orphaned placeholders that will
    never resolve.
- **`backend/src/cronJob/cronJob.service.ts`**: `getOldGames()` now calls
  `refreshTbdPlayoffGames()` (no league arg) after `refreshUndecidedPlayoffSeries()`,
  wrapped in its own try/catch so a failure never blocks the oldies flow.
- **`backend/src/games/games.controller.ts`**: `refreshByLeague()` now also calls
  `refreshTbdPlayoffGames(league)` after `getLeagueGames()` so TBD placeholders are
  resolved automatically when refreshing a single league. The dedicated
  `POST /games/refresh/tbd` endpoint has been removed in favour of this integration.
- **`backend/docs/games/games.service.ts.md`** — documents `refreshTbdPlayoffGames()`.
- **`backend/docs/cronJob/cronJob.service.ts.md`** — documents the new cron step.

## Added: shared outbound HTTP client with timeout, de-duplication and concurrency cap

The backend now routes all outbound provider calls (ESPN, HockeyTech/NHL/PWHL, Ligue Magnus scraping)
through a shared client (`src/utils/httpClient.ts`) instead of calling `fetch` directly. The crons and
data updates are **untouched** — they keep running on the same schedule and persist the same games —
but they stop issuing duplicate or unbounded upstream requests.

Three mechanisms, transparent to callers:
- **Hard timeout** (default 15 s) so a hanging connection can never block a refresh.
- **In-flight de-duplication**: concurrent calls with the same URL/body share a single network round-trip.
- **Concurrency cap** (default 6, `HTTP_MAX_CONCURRENT_REQUESTS` env) + optional short-TTL cache (15 s for
  live scores) to collapse frontend polling bursts into one upstream call.

### Changes
- **`backend/src/utils/httpClient.ts`** — new shared client: `httpRequest()`, `HttpResponse`,
  `clearHttpResponseCache()`, `getHttpStats()`.
- **`backend/src/utils/fetchData/espnAllData.ts`** — `fetchWithRetry()` delegates to `httpRequest()`;
  `getESPNGameScore()` caches live scores 15 s (`ESPN_LIVE_SCORE_CACHE_TTL_MS`). `fetchWithTimeout()`
  removed (superseded by the client).
- **`backend/src/utils/fetchData/hockeyData.ts`** — all NHL / HockeyTech / PWHL fetches go through a
  local `hockeyFetch()` wrapper (15s timeout, 1 retry); the live PWHL feed caches 15 s.
- **`backend/src/utils/fetchData/scrappingData.ts`** — `fetchWithTimeout()` delegates to `httpRequest()`.
- **`backend/src/utils/httpClient.spec.ts`** — new tests: de-duplication, TTL cache, concurrency cap,
  retries, timeout abort, stats cleanup.
- **`backend/docs/utils/httpClient.ts.md`** — new documentation.
- **`backend/docs/utils/fetchData/espnAllData.ts.md`**, **`backend/docs/utils/fetchData/hockeyData.ts.md`**,
  **`backend/docs/utils/fetchData/scrappingData.ts.md`** — updated to describe the shared client.

## Optimised: `filterGames()` historical query + compound index

`filterGames()` previously re-ran `games.filter()` for every (date × team) combination when grouping
games by day — O(days × teams × games). It now indexes the fetched games once in a `Map` keyed by
`gameDate|teamSelectedId` (O(games + days × teams)). A compound index
`{ isActive: 1, league: 1, gameDate: 1, teamSelectedId: 1, startTimeUTC: 1 }` was added to
`GameSchema` so the Mongo `$match`/`$sort` is served entirely from the index instead of a collection
scan.

### Changes

- **`backend/src/games/schemas/game.schema.ts`** — added compound index
  `{ isActive: 1, league: 1, gameDate: 1, teamSelectedId: 1, startTimeUTC: 1 }`.
- **`backend/src/games/games.service.ts`** — `filterGames()` builds a `Map` of games by
  `gameDate|teamSelectedId` before the day loop and looks up via `Map.get()` instead of repeated
  `games.filter()`.
- **`backend/docs/games/games.service.ts.md`** — documented the compound index and the in-memory
  optimisation.

## Removed: dead `favoriteTeams` support from `GET /games/league-day/:gameDate`

The route used to accept a `favoriteTeams` query param and, when it matched games of the day, prepend a leading `FAVORITES` group (a duplicate view — the same games stayed in their league group). The frontend day view no longer sends any favorites list: the star FAVORITES chip filters favorite-team games client-side, on every date, so the param and the group were never produced anymore. Both are now removed so the API and its docs only describe what actually runs.

The endpoint itself is unchanged otherwise: same grouping by league (alphabetical), same `startTimeUTC` ordering inside each group, same `leagues` / `maxResults` / `skip` params and same enrichment.

### Changes

- **`backend/src/games/games.controller.ts`** — `findByDateLeague` no longer reads/forwards the `favoriteTeams` query param.
- **`backend/src/games/games.service.ts`** — `findByDateLeague(gameDate, leagues?, maxResults?, skip?)` no longer parses a favorites list, no longer builds the `FAVORITES` group (and no longer needs the leading-group sort); JSDoc updated.
- **`backend/src/games/tests/games.controller.spec.ts`** — forwarding tests drop the `favoriteTeams` argument.
- **`backend/src/games/tests/games.service.spec.ts`** — the `findByDateLeague` suite loses the favorites cases (favorites first, omitted when no favorite plays, away-team match) and keeps grouping, alphabetical order, chronological order within each group, leagues filter + pagination and the empty-day case.
- **`backend/docs/games/games.controller.ts.md`**, **`backend/docs/games/games.service.ts.md`** — route/method descriptions updated (no favorites section).

## Added: `refreshUndecidedPlayoffSeries()` — corrects playoff series with no declared winner

The oldies daily cron (`getOldGames()` at 10:00 AM) now calls
`GameService.refreshUndecidedPlayoffSeries(10)` after its main refresh. This finds up to 10
playoff series (`recordSeasonType: 3`) whose `seriesStatus` has no declared winner
(no "wins"/"over"), picks them at random so the same ones are not processed on every run,
computes the winner from the stored home/away scores of every game in the series, and writes
the correct label (e.g. `"MIL wins series 3-1"`) to **every game of the series** — including
oldies.

- **`backend/src/games/games.service.ts`** — new public method
  `refreshUndecidedPlayoffSeries(limit = 10)`: finds undecided playoff series via MongoDB
  (`seriesStatus` without "wins"/"over"), groups them by series (league + season + both teams),
  picks up to `limit` at random, counts wins per team from `homeTeamScore`/`awayTeamScore`,
  determines the winner (4 wins for best-of-7 / 3 wins for best-of-5), and updates all games
  of the winning series via `updateMany`.
- **`backend/src/cronJob/cronJob.service.ts`** — `getOldGames()` calls
  `this.gameService.refreshUndecidedPlayoffSeries(10)` after its main oldies refresh,
  wrapped in its own try/catch so a failure never blocks the oldies flow.
- **`backend/src/games/tests/games.service.spec.ts`** — 3 regression tests: no updates when
  there are no undecided series; no updates when no team has a clear winner; all games of a
  series are updated with the correct `"XXX wins series X-Y"` label when a team clearly won.
- **`backend/src/cronJob/tests/cronJob.service.spec.ts`** — 1 test: `getOldGames()` calls
  `refreshUndecidedPlayoffSeries(10)` after the oldies refresh.
- **`backend/docs/games/games.service.ts.md`** — documents `refreshUndecidedPlayoffSeries()`.
- **`backend/docs/cronJob/cronJob.service.ts.md`** — documents the new step in `getOldGames()`.


## Fixed: stale MLB playoff `seriesStatus` not refreshed when ESPN reports the evolution only in `seriesSummary` (and not propagated to sibling series games)

A finished MLB playoff game whose ESPN payload carries no `competition.series.summary`
(so `seriesStatus` comes back empty) but reports the current series evolution in
`notes[0].headline` (mapped to `seriesSummary`, e.g. `Series tied 2-2`) kept its stale
stored `seriesStatus` (e.g. `CLE leads series 2-1`) on every refresh path. The score sync
block in `syncGameWithScore()` was gated on a non-empty `seriesStatus`, so it never ran,
and `_playoffSeriesDisplay()` prioritizes `seriesStatus` over `seriesSummary` — the wrong
label kept showing.

Additionally, the correction was not propagated to the other games of the same series:
Game 1, 2, 3 and 5 of the same ALDS kept displaying the old `seriesStatus` even after Game 4
was refreshed.

- **`backend/src/games/games.service.ts`**
  - `syncGameWithScore()`: `seriesSummary` takes precedence over `seriesStatus`
    when `seriesStatus` is empty OR when `seriesSummary` carries a MORE ADVANCED
    evolution (more games played) than `seriesStatus` (e.g. ESPN reports
    `"CLE leads series 2-1"` in `seriesStatus` but `"Series tied 2-2"` in
    `seriesSummary`). The summary is promoted to `seriesStatus` and runs through
    the forward-only replacement (`_mayReplaceSeriesStatus()`), so a stored stale
    evolution is replaced by the fetched one. After the primary game's
    `seriesStatus` is corrected, an `updateMany` propagates the new label to
    every other game of the same series (same league, same two teams in either
    home/away direction, playoff games only identified by a non-empty
    `seriesSummary`). Game-number labels (`Game 3`), non-evolution labels and
    backward moves (`wins 4-0` → `leads 3-0`) still never overwrite a stored
    evolution.
  - `create()`: the same `seriesSummary` → `seriesStatus` promotion runs on the
    schedule refresh upsert path, for both new and existing games. When
    `seriesSummary` carries a more advanced evolution than `seriesStatus`,
    `gameDto.seriesStatus` is updated accordingly before the forward-only check.
  - Oldies dedup (`getLeagueGames()` with `addMissingOnly: true`): the
    `existingResults` projection now fetches `seriesStatus`, and `sameResult`
    also compares it. A stored game whose `seriesStatus` differs from the
    freshly fetched one is **refreshed** through `create()` instead of being
    skipped, so the oldies cron also corrects stale series labels.
- **`backend/src/games/tests/games.service.spec.ts`** — 2 regression tests: a finished game
  with empty `seriesStatus` but a valid `seriesSummary` evolution replaces its stored stale
  `seriesStatus`; and refreshing one game of a series propagates the new `seriesStatus` to
  all other games of the same series.
- **`backend/docs/games/games.service.ts.md`** — documents the ESPN `seriesSummary` →
  `seriesStatus` fallback in `create()`/`syncGameWithScore()` and adds `seriesStatus` to the
  oldies dedup comparison.


## Fixed: games stored before the phase was persisted never got `recordSeasonType` backfilled (preseason retention blind spot)

The oldies dedup (`getLeagueGames()` with `addMissingOnly: true`) decided whether a stored game
was "already present" by comparing only `uniqueId`, both scores and both per-game records.
`recordSeasonType` was **not** part of the comparison, so a game written before the phase was
persisted — e.g. a 2021 NHL preseason game with no `recordSeasonType` field at all — was skipped
as identical even though the fresh ESPN fetch carried `recordSeasonType: 1`. The fetched phase was
discarded in memory and never reached `create()`.

Consequence: the 1-year preseason retention in `removeDuplicatesAndOlds()`
(`deleteMany({ recordSeasonType: 1, ... })`) can never match a document where the field is
**absent**, so those preseason games survived until the generic 6-year oldies window instead of
being deleted after one year. (They were added by ESPN — `getEachTeamSchedule()` always sets
`recordSeasonType` — but the dedup gate threw the value away before the write.)

- **`backend/src/games/games.service.ts`** — the `existingResults` projection fetches
  `recordSeasonType`, and `sameResult` also compares the phase: a stored game missing the field
  while the fetch carries one is **refreshed** through `create()`, which backfills it on the next
  oldies run. A fetch that omits the phase (`undefined`/`null`) never forces a rewrite, so the
  check still converges and a phase-less provider cannot trigger an endless refresh loop.
- **`backend/src/games/tests/games.service.spec.ts`** — 2 regression tests: a stored game without
  `recordSeasonType` is refreshed (and the field persisted), a stored game whose phase matches is
  still skipped.
- **`backend/docs/games/games.service.ts.md`** — deduplication bullets document the phase
  comparison and its backfill behavior.


## Fixed: `POST /games/refresh/records` OOM (records-only mode in `_fetchUniqueGames()`)

`refreshCurrentSeasonRecords()` collected the per-team tallies by fetching **every team's full
schedule** through `_fetchUniqueGames(league, undefined, teamRecords)` — building each game
object, deduplicating the whole batch and running `applySeasonFinalRecords()` — then discarded
all of it, keeping only the `teamRecords` side effect. On Render (460 MB heap) this exhausted
the V8 old space and killed the process.

`_fetchUniqueGames()` now has an explicit **records-only flag** (fourth argument) that never
builds game payloads: per team it fetches the cumulative record **directly** via
`getTeamRecord(league, teamId)` (now **exported** from `espnAllData.ts`), formatted by the new
`GameService._toRecordString()` helper into the stored `W-L[-T/-O]` string (`otLosses` for
hockey, `ties` for soccer/NFL/college, plain `W-L` for NBA/baseball so a `0` is never appended),
and falls back to `getTeamRecordFromSchedule()` when the detail endpoint carries no record
(e.g. college hockey). The team-logo lookup is skipped too. Per-team failures are logged and
never abort the loop, and each league ends with a per-league completion summary
(`[Records] <LEAGUE>: N/M team record(s) fetched (X via detail, Y via schedule fallback, Z without record).`)
so refresh observability stays equivalent to the full path (project rule).

`getLeagueGames()` and the oldies dry-run use the full schedule path, unchanged. A
`teamRecords` map can be passed in either mode: in full-schedule mode it collects tallies from
the schedule, while only the explicit flag selects records-only mode. The observability contract
is preserved: `getLeagueGames()` keeps its
per-team fetched-game count, per-league distinct-game summary and final saved/upserted count.

- **`backend/src/utils/fetchData/espnAllData.ts`** — `getTeamRecord` is exported.
- **`backend/src/games/games.service.ts`** — `_fetchUniqueGames()` records-only branch +
  `_toRecordString()` helper.
- **`backend/docs/games/games.service.ts.md`** — `refreshCurrentSeasonRecords()` rewritten for
  the records-only mode.


## Fixed: `DELETE /games/duplicate` returned 502 (OOM on Render)

`GameService.removeDuplicatesAndOlds()` deduplicated active games with
`this.gameModel.find({ isActive: true }).exec()`, which hydrated **every active game as a full
Mongoose document** into the Node heap. On Render (460 MB heap) that exhausted the V8 old space,
the process was killed, and Render's gateway answered **502 Bad Gateway** — the same crash
pattern as the `POST /games/refresh/records` OOM.

The query now **projects only the six fields the dedup actually reads** (`uniqueId`, `league`,
`teamSelectedId`, `startTimeUTC`, `homeTeamScore`, `awayTeamScore`) and chains **`.lean()`**, so
MongoDB returns plain JS objects instead of hydrated documents (~30× lighter). The dedup logic,
iteration order, per-league summary and return shape are unchanged.

- **`backend/src/games/games.service.ts`** — `removeDuplicatesAndOlds()` reads active games via a
  projected `.lean()` query.
- **`backend/docs/games/games.service.ts.md`** — maintenance-logic bullet documents the
  memory-safe dedup read.


## Added: weekly games retention cleanup inside the Sunday stale-teams cron

`GameService.removeDuplicatesAndOlds()` (games older than `maxYearBeforeDelete` = 6 years,
preseason games older than `preseasonYearsToKeep` = 1 year, duplicates among active games) was
manual-only (`DELETE /games/duplicate`) — no cron ever called it, so old games accumulated
until the 97 %-disk emergency purge. It now runs **first** inside the weekly Sunday 4 AM UTC
`CronService.purgeStaleTeams()` cron, **before** the stale-team purge: removing old games can
leave teams without any active game, which is exactly what the team purge then collects.
Fail-soft: a cleanup failure is logged and never blocks the team purge below.

- **`backend/src/cronJob/cronJob.service.ts`** — `purgeStaleTeams()` calls
  `gameService.removeDuplicatesAndOlds()` first (inner try/catch, result logged).
- **`backend/src/cronJob/tests/cronJob.service.spec.ts`** — 2 new tests (cleanup-before-purge
  order via `invocationCallOrder`, fail-soft when the cleanup rejects) + mock.
- **`backend/docs/cronJob/cronJob.service.ts.md`** — `purgeStaleTeams()` row documents the
  cleanup-first behavior.


## Added: per-league deletion summary on `DELETE /games/duplicate`

`GameService.removeDuplicatesAndOlds()` previously returned `undefined`. It now returns a
summary so the caller can see exactly how many games were removed, both in total and per
league:

- `totalDeleted` — grand total across all three sources (old games, old preseason games, duplicates)
- `deletedByLeague` — `{ [league]: count }` merged across all sources
- `details` — per-source breakdown (`oldGames`, `preseasonGames`, `duplicates`), each with its own `total` and `byLeague`

The per-league counts for old/preseason games come from a pre-delete `aggregate($match + $group by league)`; duplicates are counted from the in-memory objects already being removed.

- **`backend/src/games/games.service.ts`** — `removeDuplicatesAndOlds()` now counts by league before each `deleteMany` and returns the summary object.
- **`backend/src/games/games.controller.ts`** — `DELETE /games/duplicate` (`removeDuplicate()`) returns the service summary unchanged.
- **`backend/src/games/tests/games.service.spec.ts`** — 2 new tests (per-league summary + duplicate counted in summary).
- **`backend/docs/games/games.controller.ts.md`** — `DELETE /games/duplicate` row documents the returned summary.


## Fixed: playoff series status can never show "8-0" and always reflects the last game of the strict series

A playoff series is strictly the playoff games (`recordSeasonType === 3`) between the same two
teams in the same season (`${league}|${season}|${teamA}|${teamB}`). Two display bugs came from
that scope being too loose: a doubled win count produced the impossible `"MIL wins series 8-0"`
in a best-of-7, and the 16 oct. clincher did not show `"MIL wins series 4-0"` because a stale
`"MIL leads 3-0"` propagated from an earlier game hid the final status.

- **Latest-game status first** — `_latestStoredSeriesStatus()` sorts the series games by start
  time and returns the last valid stored evolution: `"X wins series Y-Z"` on the clincher, or
  `"X leads Y-Z"` / `"Series tied Y-Y"` while the series is ongoing. A decided series
  (`wins`/`over`) found anywhere wins immediately over an earlier `leads`. That label is shown
  on every game of the series (current and oldies alike); the win count is only recomputed when
  no game carries a usable stored status.
- **Impossible scores rejected** — `_isValidSeriesEvolution()` drops any evolution with more
  than 4 wins for one team or more than 7 games total (`_parseSeriesScore()`). The display
  (`_playoffSeriesDisplay()`) ignores such a stored label and falls through to the
  latest/computed status, and the write paths refuse to store one, so a stored `"8-0"`
  self-heals on the next valid evolution.
- **Counting hardened** — `_computeSeriesStatus()` dedupes on two layers: same stored row
  (`uniqueId`) plus same fixture slot (`_seriesSlotKey()` — same league, same two teams in
  either order, same start time, so a duplicated fixture with the same teams at the same hour
  only ever counts once), compares scores
  numerically (string `"6"` vs `"10"` no longer miscompares), ignores tied/non-numeric scores,
  and returns `''` instead of an impossible count when duplicates slip through (> 4 wins or
  > 7 games).
- **Forward-only writes** — `_mayReplaceSeriesStatus()` lets a stored evolution move from
  `"leads 3-0"` to `"wins 4-0"` (victory, tie or final result) but never backwards (`"wins
  4-0"` → `"leads 3-0"` is dropped). A game-number label (`"Game 3"`, `"NLCS - Game 4"`, via
  `_isGameNumberLabel()`) only says *which* game of the series a document is: it belongs in
  `seriesSummary`, is never stored in `seriesStatus`, and can never overwrite a stored
  evolution (on a game with no status it is rerouted to the summary; a stored `"Game N"`
  itself stays updatable so PWHL numbering still works). The stored advancement is still never wiped (empty and
  non-evolution payloads are dropped as before). Applies in `create()`, `syncGameWithScore()`
  and the series propagation, which now writes to every game of the strict series (same league
  + season + both teams + phase 3) instead of only future games, skipping any game that is
  already ahead.

- **`backend/src/games/games.service.ts`** — `_parseSeriesScore`, `_isValidSeriesEvolution`,
  `_mayReplaceSeriesStatus`, `_isGameNumberLabel`, `_seriesSlotKey`, `_gameSortTime`, `_latestStoredSeriesStatus`, hardened
  `_computeSeriesStatus` + `_precomputeSeriesStatus`, forward-only guards in `create()` /
  `syncGameWithScore()` / propagation, invalid-label bypass in `_playoffSeriesDisplay()`.
- **`backend/src/games/tests/games.service.spec.ts`** — 11 new tests (latest-game final status,
  ongoing-series status on every game, `"8-0"` ignored, > 7 games never counted, duplicated
  fixture counted once, swapped home/away duplicate counted once, no backward
  move, `"8-0"` rejected then self-healed, game-number label never overwrites an evolution,
  game-number rerouted to summary, game-number blocked in score sync).
- **`backend/docs/games/games.service.ts.md`** — series scope, latest-game priority, validity
  and forward-only rules documented.


## Added: real DB deletion of old games + 1-year retention for preseason games

`GameService.removeDuplicatesAndOlds()` (manual `DELETE /games/duplicate`) now really
removes documents from MongoDB in two steps:

- **Old games** — `deleteMany` on `startTimeUTC` / `gameDate` older than
  `maxYearBeforeDelete` (6 years), unchanged behavior.
- **Preseason games** — new `deleteMany` with `recordSeasonType: 1` and a cutoff of
  `preseasonYearsToKeep` (1 year): a preseason game stays 1 year in the DB, then it is
  really deleted, even when the 6-year window has not expired.

- **`backend/src/games/games.service.ts`** — new `preseasonYearsToKeep = 1` field, second
  `deleteMany` + log in `removeDuplicatesAndOlds()`, fixed stale "5 years" comments.
- **`backend/src/games/tests/games.service.spec.ts`** — new `removeDuplicatesAndOlds retention`
  suite (2 `deleteMany` calls, preseason filter with `recordSeasonType: 1` and ~1-year cutoff).
- **`backend/docs/games/games.service.ts.md`** — maintenance logic documents both retentions.

## Fixed: Olympic teams deduplicated in the team catalog output

The backend returned separate `OLYMPICS-HOCKEY-{GENDER}-{PAYS}` and
`OLYMPICS-BASKETBALL-{GENDER}-{PAYS}` documents, so the same country appeared
twice in the team selector (once per sport).

- **`backend/src/teams/teams.controller.ts`** — `GET /teams` now deduplicates Olympic teams in the HTTP response to one entry per country/gender (`OLYMPICS-{MEN|WOMEN}-{PAYS}`). The representative ID is unified to `OLYMPICS-{GENDER}-{COUNTRY}` (first-encountered team wins; no sport-specific tie-break).
- **`backend/src/teams/teams.service.ts`** — `generateLeaguesTeamsAndColorsFiles()` deduplicates `Teams.tsx` the same way via a new private `dedupOlympicTeams()`. `TeamService.findAll()` is intentionally **not** deduplicated: `GameService` relies on it for per-sport enrichment (`_fetchUniqueGames`) and league discovery (`getAllGames`).
- **`backend/src/teams/tests/teams.service.spec.ts`** — covers `dedupOlympicTeams()` (single entry per country/gender, non-Olympic teams untouched, empty/undefined input).

## Changed: `Teams.tsx` only lists teams that actually play (≥10 games, ≥1 for Olympics)

`TeamService.generateLeaguesTeamsAndColorsFiles()` now filters the teams written to
`frontend/constants/Teams.tsx` by active-game count, computed via
`countActiveGamesByTeam()`:

- **Regular leagues** — at least `TEAMS_CONSTANT_MIN_GAMES` (10) active (non-preseason) games.
- **Olympic teams** (`OLYMPICS-*` ids) — at least 1 active game, so country delegations are never empty.

Teams marked `isActive: false` and `HistoricalTeams` entries remain excluded as before. The same
filter is applied by `updateLeagues.js` (two API calls: `?minGames=10` + `?minGames=1`) and by the
frontend `fetchTeams()` (merged result cached in session storage for 24 h).

- **`backend/src/teams/teams.service.ts`** — `generateLeaguesTeamsAndColorsFiles()` filters teams
  by active-game count before writing `Teams.tsx`; new constants `TEAMS_CONSTANT_MIN_GAMES` (10),
  `TEAMS_CONSTANT_MIN_GAMES_OLYMPICS` (1) and `OLYMPICS_PREFIX`.
- **`updateLeagues.js`** — fetches teams with `?minGames=10` and `?minGames=1`, keeps Olympic entries
  only from the second call, merges and writes `Teams.tsx`.
- **`frontend/utils/fetchData.ts`** — `fetchTeams()` background refresh now calls `?minGames=10`
  and `?minGames=1` and merges the results.

## Added: computed playoff series status for games without stored `seriesStatus`

### Context

Playoff games stored without a `seriesStatus` (older seasons where ESPN never provided
`series.summary`, or leagues such as PWHL that never carry it) fell back to the round label
(`seriesSummary`, e.g. `NLDS - Game 3`) or to nothing in the record slots. The evolution
(`MIL leads 3-0`, `Series tied 2-2`, `MIL wins series 4-2`) was therefore invisible for those
games.

### Behavior

A new read-time computation derives the series evolution from the other stored games of the same
series (same league, same two teams, same season, phase 3):

- **`_seriesKey(game)`** — groups games by `${league}|${season}|${teamA}|${teamB}` with teams
  sorted, independent of home/away swaps across the series.
- **`_computeSeriesStatus(seriesGames, currentGame)`** — counts wins per team from completed
  games and returns `X leads Y-Z`, `Series tied Y-Y` or `X wins series Y-Z` (series decided at
  4+ wins, or 3 wins across 5 games for best-of-5).
- **`_precomputeSeriesStatus(games)`** — called before enrichment in every read route
  (`findAll`, `findByDate`, `findRecentFormGames`, `_findEnrichedGamesForDay`). Runs one DB
  query per series and caches the result in `_computedSeriesStatusMap` keyed by `uniqueId`.
- **`_playoffSeriesDisplay()`** — consults the computed map when `seriesStatus` is empty,
  falling back to `seriesSummary` as before.

The computation is independent of ESPN and applies to any league (PWHL, etc.). Stored documents
are never modified — this is display-time only. The series-evolution guard from the previous
change still protects any stored `seriesStatus` from being overwritten by a refresh.

### Files changed

- `backend/src/games/games.service.ts` — `_seriesKey`, `_isPlayoffGame`, `_computeSeriesStatus`,
  `_precomputeSeriesStatus`, `_seriesDisplayForPhase`, `_computedSeriesStatusMap`,
  modified `_playoffSeriesDisplay`, `_precomputeSeriesStatus` calls in `findAll`,
  `findByDate`, `findRecentFormGames` and `_findEnrichedGamesForDay`.
- `backend/src/games/tests/games.service.spec.ts` — new `computed series status` suite
  (14 tests: `_computeSeriesStatus` pure-function tests, `_precomputeSeriesStatus` integration
  tests, `_playoffSeriesDisplay` computed-status tests).
- `backend/docs/games/games.service.ts.md` — computed series status documented.

## Fixed: a stored playoff series evolution is only replaced by another evolution

### Context

During the MLB playoffs, the read routes correctly displayed the series evolution (`seriesStatus`
such as `MIL leads 3-0`) in the record slots, but after a scheduled refresh ran, the same game
fell back to the round label (`seriesSummary` such as `NLDS - Game 3`).

Root cause: the refresh cron (`getLeagueGames()` → `create()` upsert) re-fetches schedules from
ESPN's **team-schedule endpoint** (`teams/{id}/schedule`), which does **not** carry
`competitions[].series.summary` at all — only the round headline (`notes[0].headline`, e.g.
`NLDS - Game 3`). The mapping therefore emits `seriesStatus: ''`, and `create()`'s
`Object.assign(existingGame, gameDto)` let that empty value **wipe** the stored evolution on every
refresh. The display (`_playoffSeriesDisplay()`) then fell back to `seriesSummary`. The score-sync
path (`syncGameWithScore()`) already rejected empty values, but neither write path enforced any
rule about *which shape* may replace a stored evolution, and `create()` had no guard at all.

### Rule implemented

A stored playoff series **evolution** (`seriesStatus`) is only ever replaced by **another
evolution**:

- a team **leading** the series — `MIL leads 3-0`, `EDM lead series 3-2`;
- the series **tied** — `Series tied 2-2`, `Tied 1-1`;
- a team having **won** the series — `MIL wins series 4-2`, `Series over`.

Anything else never overwrites it: an empty fresh status, or a non-evolution label such as a round
name (`NLDS - Game 3`). The round label `seriesSummary` follows the plain non-empty rule (an empty
fresh value never wipes a stored one). A stored **non-evolution** status (PWHL labels every game
`Game N`) keeps the previous behavior: any non-empty fresh value updates it.

### Solution

- **`GameService.seriesEvolutionPattern` + `GameService._isSeriesEvolution()`** (new, next to
  `decidedSeriesPattern` / `_isSeriesDecided()`): shape check shared by both write paths.
- **`create()`** — new series guard next to the existing record guard: on an existing game, an
  empty fresh `seriesStatus` is dropped, and a non-evolution fresh status is dropped when the
  stored one is an evolution; `seriesSummary` drops an empty fresh value.
- **`syncGameWithScore()`** — the non-empty guard on `seriesStatus` is upgraded to the same
  evolution rule (`seriesSummary` unchanged).
- **`create-game.dto.ts` / `update-game.dto.ts`** — `seriesSummary` / `seriesStatus` are now
  declared (optional) so the guards are type-safe; every schedule mapping already sent them.

### Files changed

- `backend/src/games/games.service.ts` — pattern, helper, `create()` guard, sync guard.
- `backend/src/games/dto/create-game.dto.ts`, `backend/src/games/dto/update-game.dto.ts` —
  optional series fields.
- `backend/src/games/tests/games.service.spec.ts` — new `create — playoff series fields` suite
  (6 tests: empty payload kept out, round label kept out, fresh evolution applied, tied-series
  applied, empty summary kept, first evolution stored) + 2 new `syncGameWithScore` series tests
  (round label cannot replace an evolution; a stored non-evolution label still updates).
- `backend/docs/games/games.service.ts.md` — evolution rule documented for both write paths.

## Added: `GET /teams?minGames=<n>` filters the catalog by game count

### Context

`GET /teams` returns the whole catalog (~1,700 entries across every league), including teams with
no fixture at all — off-season franchises, historical programs, teams imported from an oldies game
that never got another fixture. The frontend only needs the teams that actually have games, so the
endpoint can now filter on that.

### Behavior

- `GET /teams?minGames=4` returns only the teams with **at least 4 active games** (past or
  upcoming) — i.e. "more than 3 games". The threshold is inclusive and **truncated**, never
  rounded: `'3.9'` behaves as `3`, so a fractional input can never silently raise the bar.
- Omitting the parameter, or passing `0`, a negative or a non-numeric value, returns the
  **unfiltered** catalog — byte-for-byte what the endpoint returned before. Every existing caller
  is unaffected.
- Teams marked `isActive: false` (historical franchises, records imported from old games) are
  excluded **while the threshold is set**: a retired team can never become selectable, whatever
  its counted games. The unfiltered catalog keeps them — display and opponent metadata must
  never be filtered.

### Why the count is computed at read time, not stored

The counts are **not** persisted on the team documents. The games collection has roughly ten
write/delete paths — `create()` (upsert), `removeDuplicatesAndOlds()`,
`_deleteGamesOfPurgedTeams()`, `_deleteUnlinkedTeams()`, `remove()`/`removeAll()`/`removeLeague()`,
`unactivateGames()`, the grace-period/decided-series deactivations, and the disk-capacity purge
that deletes a **whole month** at once. A counter maintained incrementally would drift silently the
first time one of them is missed, and a drifted counter hides teams with no error anywhere. The
aggregation below is cheap enough that storing a denormalized copy buys nothing.

### Solution

- **`TeamService.countActiveGamesByTeam()`** — one aggregation
  `[{ $match: { isActive: true, recordSeasonType: { $ne: 1 } } },
  { $group: { _id: '$teamSelectedId', count: { $sum: 1 } } }]`
  returning a `Map<uniqueId, number>`, memoised for 5 minutes
  (`ACTIVE_GAME_COUNT_CACHE_TTL_MS`).
  - **Counted on `teamSelectedId`, never on `homeTeamId`/`awayTeamId`**: a match is stored
    **twice** (one document per participating feed, `uniqueId` prefixed by that team — `NHL-ANA-…`
    and `NHL-VGK-…`) and both copies carry the same `homeTeamId`/`awayTeamId`, so counting either
    of those would **double every total**. `teamSelectedId` yields exactly one document per team
    per match. The synthetic placeholder rows of `findByDateHour()` (empty `teamSelectedId`) and
    legacy documents without the field are skipped.
  - **Preseason games are excluded** — see the "Fixed: preseason games no longer make a team
    selectable" entry below for the reasoning and the `$ne` vs `$in` subtlety.
  - Inactive games (decided series, expired grace period, stale unresolved fixtures) are excluded,
    so the count matches what the app actually shows.
- **`TeamService.clearActiveGameCountCache()`** — drops the memo. Called by `GameService` from
  every path that changes the game set: both exits of `getLeagueGames()` (normal + oldies
  `addMissingOnly`), `remove()`, `removeAll()`, `removeLeague()`, `removeDuplicatesAndOlds()`,
  `unactivateGames()` and `purgeOldestMonth()`. Called through optional chaining so a partially
  mocked `TeamService` cannot break an unrelated test.
- **`TeamService.findAll(leagues?, options?)`** — new `options.minGames`; the filter is applied by
  a private `filterByMinGames()` that short-circuits when the threshold is `0`, so **no
  aggregation runs** unless it was actually asked for. `normalizeMinGames()` does the parsing.
  With a positive threshold the Mongo filter also carries `isActive: { $ne: false }` (keeps
  documents written before the field existed, same reasoning as the `recordSeasonType` `$ne` in
  the count), and `filterByMinGames()` repeats the `isActive` guard in JS so the bootstrap branch
  — where the teams come from `getTeams()` rather than from the query — is covered too.
- **`teams.module.ts`** — registers the **Game schema** in `MongooseModule.forFeature` so
  `TeamService` can query the games collection. This is the schema only: it does **not** import
  `GameModule`/`GameService`, so the dependency direction stays one-way
  (`GameModule` → `TeamModule`) and no circular dependency is introduced; `forFeature` also reuses
  the model already compiled on the shared connection.
- **`game.schema.ts`** — new compound index `{ isActive: 1, teamSelectedId: 1, recordSeasonType: 1 }`.
  Without it the `$match` cannot be applied in the index, so every active game document would be
  fetched just to be grouped; with it the aggregation is served entirely from the index and reads
  **no game document at all**.

### Performance

The aggregation touches the games collection once per request at most (5-minute memo), and is
served entirely from the index. `GET /teams` is a low-frequency route — the frontend caches it for
24 h (`frontend/utils/fetchData.ts`, `fetchTeams()`) and `updateLeagues.js` calls it by hand — so
the added cost is negligible.

### Files changed

- `backend/src/teams/teams.service.ts` — `countActiveGamesByTeam()`,
  `clearActiveGameCountCache()`, `filterByMinGames()`, `normalizeMinGames()`, the
  `options.minGames` parameter of `findAll()`, the Game model injection and the TTL constant.
- `backend/src/teams/teams.controller.ts` — `@Query('minGames')` on `GET /teams`.
- `backend/src/teams/teams.module.ts` — Game schema registered in `forFeature`.
- `backend/src/games/schemas/game.schema.ts` — the covering index (see the follow-up entry for its
  final shape).
- `backend/src/games/games.service.ts` — `clearActiveGameCountCache()` calls on every game
  write/delete path.
- `backend/src/teams/tests/teams.service.spec.ts` — new `countActiveGamesByTeam` suite (grouping
  key, empty `teamSelectedId`, TTL reuse, TTL expiry, manual invalidation) and `findAll minGames
  filter` suite (inclusive threshold, teams with no game, no aggregation without the param,
  invalid values, fractional truncation, league filter still applied, inactive teams dropped from
  the selection but kept in the unfiltered catalog, inactive teams dropped on the bootstrap
  branch).
- `backend/src/teams/tests/teams.controller.spec.ts` — the query param is forwarded; absent param
  passes `undefined`.
- `backend/src/games/tests/games.service.spec.ts` — new `active game count cache invalidation`
  suite (normal refresh, oldies refresh, single delete, league delete, duplicate cleanup,
  disk-capacity purge); `clearActiveGameCountCache` added to the mocked `TeamService`.
- Docs: `backend/docs/teams/teams.service.ts.md`, `backend/docs/teams/teams.controller.ts.md`,
  `backend/docs/games/games.service.ts.md`.

## Fixed: preseason games no longer make a team selectable

### Problem

The first version of `countActiveGamesByTeam()` counted **every** active game. Preseason games are
stored exactly like regular-season ones, so a team that only ever appears in exhibitions — or a
franchise imported from a preseason fixture and never seen again — accumulated enough friendlies to
cross the threshold and became selectable as a favorite / Calendar team / Schedule filter, even
though it never plays the official season. The point of the filter is precisely to surface only the
official teams.

### Solution

- **`recordSeasonType: { $ne: 1 }`** added to the aggregation's `$match` (`1` = preseason,
  `2` = regular season, `3` = playoffs — a field that already existed and is written by every
  provider: ESPN `seasontype`, NHL `gameType`).
- **A `$ne`, not an `$in: [2, 3]`** — the important subtlety. It only drops games **positively
  known** to be preseason, so it keeps:
  - documents stored before `recordSeasonType` was persisted (no phase at all), which an `$in`
    would silently discard and with them the real teams they belong to — the same reasoning as
    `_propagateTeamRecordToSeasonGames()`, which matches `{ $in: [2, null] }`;
  - the entire **PWHL** feed, whose HockeyTech mapping reports no phase, so an `$in` would have
    dropped every PWHL team out of every selector.
- **`game.schema.ts`** — the index became
  `{ isActive: 1, teamSelectedId: 1, recordSeasonType: 1 }` so the phase is evaluated inside the
  index and the aggregation stays free of document reads.
- **`PRESEASON_RECORD_SEASON_TYPE`** — named constant in `teams.service.ts`, since "not a preseason
  game" is the whole point of the filter.

### Files changed

- `backend/src/teams/teams.service.ts` — the `$ne` filter, the named constant, the rewritten
  `countActiveGamesByTeam()` JSDoc.
- `backend/src/games/schemas/game.schema.ts` — `recordSeasonType` added to the covering index.
- `backend/src/teams/tests/teams.service.spec.ts` — the aggregation assertion now covers the phase
  filter, plus a regression test pinning `$ne: 1` (and rejecting `$in: [2, 3]`) so a future
  "simplification" cannot silently hide the legacy and PWHL teams.
- Docs: `backend/docs/teams/teams.service.ts.md`.

## Added: season records propagate to every game of the current season (past and upcoming)

### Context

An upcoming NHL game of an already-started season displayed `0-0-0` (e.g. `NHL-OTT-401892507`,
2026-10-15) while finished games of the same team already carried real tallies (`5-2-0`). The
stored per-game record is written at fetch time and only loosely maintained afterwards, so a
game could keep its initial `0-0-0` (or any frozen value) forever while `team.record` evolved —
and the reader shows `game.homeTeamRecord || team.record`, i.e. the stale stored value wins.

### Behavior

- **In-progress regular season**: every game of the season — **past and upcoming** — carries the
  team's **latest** record, refreshed on each record evolution (result of a game, twice-daily
  cron), so all views (day views, schedule, results) always show the current tally.
- **First recording of a season**: every game of a not-yet-started phase is initialized to
  `0-0-0` (past and upcoming alike) — the season's starting record, replaced by the propagation
  as soon as the tally evolves.
- **Playoffs / finished seasons / off-season**: untouched — playoff records stay game-specific
  and a finished season keeps its verified final tally.

### Solution

- **`GameService._propagateTeamRecordToSeasonGames(league, teamUniqueId, record)`** (new, with
  `_currentSeasonStart()`): one `updateMany` limited to the current season
  (`gameDate >= season start` from `getLeagueConfig()`, `recordSeasonType: { $in: [2, null] }`
  — regular-season phase, also matching documents stored before the phase was persisted),
  rewriting only the team's own side via an aggregation-pipeline `$set` + `$cond`, with an
  `$expr` guard so unchanged rows are never touched. Guard rails: only while the league's
  regular-season window covers today and the playoffs window does not; unusable window
  (unknown league / `99` placeholder) → skip; write failures logged, fail-soft.
- **Call sites**: `syncGameWithScore()` (each fresh team tally — immediate propagation) and
  `refreshCurrentSeasonRecords()` (twice-daily cron — bulk propagation that **self-heals**
  stale stored values such as a frozen `0-0-0`, logged as
  `[Records] Propagated fresh tallies to N season game(s).`).
- **`applySeasonFinalRecords()`** (`espnAllData.ts`) — the `!phaseStarted` branch now writes
  `0-0-0` on **every** game of the phase instead of clearing upcoming games to `''`.

### Files changed

- `backend/src/games/games.service.ts` — helpers, both call sites, updated
  `refreshCurrentSeasonRecords()` JSDoc.
- `backend/src/utils/fetchData/espnAllData.ts` — initial `0-0-0` for a not-started phase.
- `backend/src/games/tests/games.service.spec.ts` — shared `updateMany` mock now resolves an
  exec-able result; new `_propagateTeamRecordToSeasonGames` suite (correct filter/pipeline,
  off-season skip, playoffs skip, unusable window, fail-soft); sync propagation test; cron
  propagation test.
- `backend/src/utils/fetchData/espnAllData.spec.ts` — unstarted-phase expectations switched
  from `''` to `0-0-0` + new past/upcoming initialization test.
- Docs: `backend/docs/games/games.service.ts.md` (new helper section, enrichment chain, cron
  wording), `backend/docs/utils/fetchData/espnAllData.ts.md`, `backend/docs/cronJob/cronJob.service.ts.md`.

## Restored: playoff series status displayed in priority of the season record (read routes)

### Context

The read routes (`GET /games/league-day/:gameDate`, `GET /games/hour/:gameDate`, `/games/date`,
team views…) used to show the playoff series label (`seriesStatus` such as `MIL leads 2-1`,
falling back on `seriesSummary` such as `NLCS - Game 2`) **in the record slots, ahead of the
season record**. The record-isolation fix (« records are isolated by preseason, regular season,
and playoffs ») removed that display priority from `_enrichGameWithTeamData()`, and since the
frontend never renders `seriesSummary` / `seriesStatus` directly (they only exist on
`GameFormatted`), no view showed the series status any more. Worse, `syncGameWithScore()`
overwrote both stored fields on **every** score sync, so a fresh payload carrying an empty
`series.summary` (common once a playoff game is finished) wiped the stored status — visible on
the finished NLCS/ALCS games of 2026-10-12 (`seriesStatus: ""`).

### Behavior restored

Per the requested display rules (display-time only — **stored** records are never modified):

- **Playoff game** (phase `recordSeasonType === 3`): show `seriesStatus`, then `seriesSummary`,
  then the season record when the game carries no series info — whether the season/playoffs are
  finished or in progress.
- **Regular-season game**: always the season record (latest available tally for past and
  upcoming games of an in-progress season; the verified final tally / previous-season or
  `0-0-0` fallback for a finished or not-yet-started phase), unchanged.
- Both record slots (home and away) show the same series label.

### Solution

- **`GameService._playoffSeriesDisplay(game)`** (new private helper + `nonSeriesLabelPattern`):
  returns the series label to display. A stored phase is authoritative when present (only `3`
  may override the record); documents stored before the phase existed decide from the label
  content, so a regular-season note (`Regular Season`, `Game 2 of 3`, `Doubleheader …`, bare
  `Game N` from the PWHL mapping) can never replace a record.
- **`_enrichGameWithTeamData()`** prefixes its record chain with that helper.
- **`game.schema.ts`** — new optional `recordSeasonType` prop (1 = preseason, 2 = regular
  season, 3 = playoffs): every schedule mapping already computed it but Mongoose strict mode
  dropped it on save, so read paths could not tell a playoff game from a regular-season one.
  Persisting it also makes the `_freezeSeasonRecords()` projection (which already selected it)
  meaningful. Existing documents fall back to the label-content check until their next refresh.
- **`syncGameWithScore()`** — `seriesSummary` / `seriesStatus` are now overwritten only by a
  non-empty fresh value, so an empty score payload can no longer wipe a stored status.

### Files changed

- `backend/src/games/games.service.ts` — helper, enrichment priority, non-empty sync guard.
- `backend/src/games/schemas/game.schema.ts` — persisted `recordSeasonType`.
- `backend/src/games/tests/games.service.spec.ts` — the 2 enrichment tests asserting the old
  behavior were rewritten to the restored rules (status priority, empty-status fallback, playoff
  game without series info, regular-season protection, legacy content fallback), plus 2 new
  `syncGameWithScore` series-preservation tests.
- `backend/docs/games/games.service.ts.md` — new `_enrichGameWithTeamData()` section, clarified
  stored-vs-displayed wording, sync guard documented.

## Added: Ligue Magnus scraping module (`src/utils/fetchData/scrappingData.ts`)

### Context

The goal is to eventually display Synerglace Ligue Magnus fixtures (games **and** teams) in the app.
The calendar page (https://liguemagnus.com/calendrier/?…&poule=714…) looked at first like an HTML
scraping job (cheerio + axios), but inspection showed its match container
(`.calendrier-general-compet`) ships **empty**: the site loads fixtures client-side from the
WordPress AJAX endpoint `admin-ajax.php?action=get_rencontres`, which answers JSON built from the
hockeynet.fr feed. Scraping therefore targets that JSON endpoint — no HTML parsing and **no new
dependency** (global `fetch`, like the other providers).

### What was added

- **`src/utils/fetchData/scrappingData.ts`** — `ScrappingData` class:
  - `getLigueMagnusRencontres(query?)`: fetches every fixture of a phase, paging on
    `meta.last_page` (default `par_page=1000` answers the whole regular season in one request),
    **deduping by rencontre id** so a wrapping cursor can never double-count games, with one
    fetched-match count logged per page (crawl observability).
  - `scrapeLigueMagnus(query?)`: current entry point — fetch, then `console.log` a summary
    (finished/upcoming/postponed counts + distinct teams), a one-line-per-fixture digest
    (`formatRencontreLine`, e.g. `2026-09-15 20:00  GAP 2 - 1 CHAMONIX`) and the full raw payload.
    Returns `[]` and logs the error on failure (same fail-soft style as `HockeyData` /
    `ESPNAllData`).
  - `buildLigueMagnusUrl()` maps every filter (`phase_id`, `date_min`, `date_max`, `journee`,
    `equipe_id`, `competition_id`, `par_page`) onto the endpoint, with a 15s `AbortController`
    timeout and browser-like headers (same approach as ESPN's `fetchWithTimeout`).
  - Default phase id **`714`** = "Saison régulière" 2026-27 (264 fixtures, 12 clubs); phase ids are
    season-specific and documented as such.
- **`src/utils/fetchData/scrappingData.spec.ts`** — 11 tests: URL/filter mapping, single-page fetch,
  multi-page aggregation with dedupe, the three `console.log` outputs, fail-soft behaviour on network
  errors and non-2xx answers, and the line formatter.
- **`docs/utils/fetchData/scrappingData.ts.md`** — endpoint reverse-engineering, types, data flow
  and the list of steps still required for the database integration (`League` enum value,
  `LigueMagnusRencontre → GameFormatted`, `LigueMagnusTeam → TeamType`, hooks in `GameService` /
  `TeamService`).

Scope is deliberately **read-only for now**: nothing is written to MongoDB and no league is
registered yet.

## Fixed: conference-parented college teams (Sun Belt, SWAC, …) were classified non-D1


### Problem

ESPN no longer parents every college team to its division: all Sun Belt programs
report `groups.parent.id = 37` (the Sun Belt Conference itself), all SWAC programs
`31`, SEC-baseball teams `27`, etc. The D1 check only tested the **direct** parent id
against `D1_PARENT_IDS` (`NCAAF 80/81`, …), so those programs — Arkansas State,
Appalachian State, Coastal Carolina, Georgia Southern/State, James Madison, Louisiana
Tech, Marshall, ODU, South Alabama, Southern Miss, Troy, Louisiana, Charlotte, Texas
State, plus every SWAC school (Alabama A&M, Alabama State, Alcorn, Florida A&M,
Jackson State, Texas Southern…) — were classified non-D1: skipped at team discovery
and excluded from schedule crawls ("vu en autre division que division 1"). The same
staleness hit `NCCABB` (baseball): `D1_PARENT_IDS` said `27`, which is now the SEC
conference id — the D1 division root is `26` — so D1 baseball teams such as Tennessee
(parent `25`) were dropped too. Two fallbacks were also wrong: the league roster
(`teams?limit=1000`) no longer carries any `groups` field at all (0/762 NCAAF
entries), yet a fetched-but-groupless roster was treated as proof of non-D1 (wrongly
dropping any team whose detail fetch failed), and a payload whose `groups` had no
parent (NAIA programs) could not be resolved at all.

### Fix

- **`src/utils/fetchData/espnAllData.ts`**
  - `getGroupParentId()`: reads a group's parent from ESPN's core API
    (`.../v2/sports/{sport}/leagues/{league}/seasons/{year}/types/2/groups/{id}`,
    current then previous season), cached six hours, failures remembered for 60s.
  - `resolveD1ViaGroupHierarchy()` / `resolveD1FromGroups()`: a team is D1 when any
    node of its `groups.id → parent → …` chain is a `D1_PARENT_IDS` root (NCAAF
    `80/81`, NCAAB/WNCAAB `50`, NCCABB `26`). A direct D1 parent short-circuits
    without a hierarchy fetch; an unresolvable chain is "unverifiable", never
    non-D1.
  - `isD1ScheduleTeam()`: four-step degradation — detail + hierarchy walk → league
    roster entry (same walk; an id absent from a fetched roster that carries
    division info is provably non-D1) → fail-open (team kept, warning, nothing
    cached) when the roster carries no `groups` at all or is unreachable. The warn
    message distinguishes "fetched but carries no division info" from "unavailable".
  - `getESPNTeams()`: the discovery filter uses the same hierarchy walk and stays
    fail-open on unverifiable teams.
  - `D1_PARENT_IDS[NCCABB]` `27` → `26` ("NCAA Division I" of college-baseball).
  - `resetESPNDivisionCachesForTests()` also clears the hierarchy cache.
- **`src/utils/fetchData/espnAllData.spec.ts`** — regression suite: Sun Belt / SWAC
  conference-parented teams kept via the hierarchy walk; NAIA (`186`, no parent)
  proven non-D1 from the detail payload; D2 chain (CIAA `104 → 57 → 35 → 99`)
  excluded and cached; roster fallback updated (NCCABB groupless entry); fail-open +
  no caching when the roster carries no groups or the hierarchy is unreachable;
  schedule-filter mocks updated for the hierarchy lookups.
- **`docs/utils/fetchData/espnAllData.ts.md`** — documents the hierarchy walk and
  the updated fail-open rules.

### Live validation

`isD1ScheduleTeam()` probed against the real ESPN APIs: Arkansas State, JMU, Troy
(Sun Belt), Alabama A&M, Jackson State (SWAC), Notre Dame → D1; Bowie State
(CIAA/D2), Virginia Lynchburg and UFTL (NAIA) → non-D1; Tennessee, Vanderbilt and
Dallas Baptist baseball (NCCABB `26` chains) → D1. All 363 backend tests pass.


## Fixed: `POST /games/refresh/records` was swallowed by `POST /games/refresh/:league`

### Problem

Calling `POST /games/refresh/records` produced the ghost-league logs
`Data for RECORDS is stale…` / `[Schedule] RECORDS: fetched schedules for 0 team(s)` /
`[Games] RECORDS refresh complete: 0 distinct game(s) fetched` — and no team
record was ever refreshed. Root cause: NestJS matches routes **in declaration
order**, and the parameterized `@Post('/refresh/:league')` was declared **before**
the concrete `@Post('refresh/records')`. So `refresh/records` was consumed as
`league = 'records'`, `getLeagueGames()` normalized it to `RECORDS`, found no
teams, fetched nothing, and returned — while the real `refreshCurrentSeasonRecords()`
handler was unreachable.

### Fix

- **`src/games/games.controller.ts`**
  - Moved `refresh/records` and `refresh/finalize-season` **above**
    `/refresh/:league`, with a `NOTE` comment explaining the ordering
    constraint so a future addition cannot re-break it.
  - `refreshByLeague()` now validates the param against the `League` enum and
    throws `404 League <X> not found` for unknown names (belt and braces: a
    typo'd league can no longer silently run a 0-team ghost refresh).
- **`src/games/tests/games.controller.spec.ts`** — regression tests: unknown
  league (`'records'`) rejected with 404 without calling `getLeagueGames`;
  lowercase league still accepted.
- **`docs/games/games.controller.ts.md`** — documents the 404 validation and
  the declaration-order constraint.

> ⚠️ This was only reproducible on the deployed backend: you must redeploy (or
> restart the local server) for the fix to take effect. Then re-run
> `POST /games/refresh/records` — it will finally hit
> `refreshCurrentSeasonRecords()` and update `team.record`.

## Changed: a college game is kept as soon as ONE side is Division 1

### Problem

The per-game Division 1 filter kept a college fixture only when **both**
participants were D1 (`teamDivisionResults.every(Boolean)`), so a D1 program's
game against a lower division (D2/D3) was silently dropped from its schedule.
Those fixtures are part of a D1 program's calendar and must be stored: a D1
team's buy game against a small D3 school is a legitimate game of the followed
team.

Only a fixture between two teams that are **both** provably non-D1 has no place
in the database.

College hockey is the standing exception: ESPN reports the same group parent
(`51`) for D1, D3 and non-NCAA (U Sports) programs, so no per-game division
verdict is possible. Every game of `NCAAMH` / `NCAAWH` is kept.

### Fix

- **`src/utils/fetchData/espnAllData.ts`**
  - Per-game filter now uses `some(Boolean)` instead of `every(Boolean)`: one
    D1 participant is enough. This makes it a safety net, since the upstream
    `getD1ScheduleTeamIds()` pre-filter already only requests schedules for D1
    teams — a non-D1-vs-non-D1 fixture only reaches it when a team had to be
    kept fail-open during an ESPN outage.
  - New exported **`UNVERIFIABLE_DIVISION_LEAGUES`** (`ReadonlySet<string>` =
    `NCAAMH`, `NCAAWH`): for those leagues the per-game filter is skipped
    entirely, so every fetched game is kept. The `NCAAMH_D1_TEAMS` /
    `NCAAWH_D1_TEAM_IDS` allowlists still decide **which teams** have their
    schedule requested — unchanged.
  - The league exclusion summary log now reads
    `excluded N distinct game(s) with no participant verified as D1 …`.
- **`src/utils/fetchData/espnAllData.spec.ts`** — the two cases that used to
  assert exclusion now assert the game is saved (D1 side only, whether the
  opponent is unknown to both ESPN sources or provably D3); new cases cover a
  non-D1-vs-non-D1 exclusion through the fail-open path, the identical behavior
  on the oldies (`season`) path, and an `NCAAMH` game against an
  allowlist-unknown opponent being kept with no per-game lookup.
- **`docs/utils/fetchData/espnAllData.ts.md`** — documents the per-game rule,
  its safety-net role, and the hockey keep-everything exception.

### Notes / non-regression

- **Both fetch paths behave identically**: the per-game check runs after the
  date cutoff and is independent of `season`, so the live/forced refresh and
  the historical oldies recovery (`getLeagueGames({ season })`,
  `addMissingOnly`) apply the same rule — a past D1-vs-D3 fixture is recovered
  just like an upcoming one. Covered by a dedicated test.
- Team-level D1 filtering (`getESPNTeams()`, `purgeNonD1Teams()`) is unchanged:
  only D1 teams are stored and crawled, including the hockey allowlists.
- Malformed competitor events are still skipped and logged separately.
- An incomplete schedule payload still fails the league refresh explicitly.
- Per-team fetched-game logs, the league distinct-game summary, and the final
  saved/upserted count in `GameService.getLeagueGames()` are untouched.

## Added: finished-season records finalization cron (every ~15 days)

Upcoming games now show the current `team.record` (see the entry below), so once a
season is over its final tally would keep showing on the next season's fixtures
until games are played again. A new cron closes that gap: for any league that has
gone **two months without a game starting** (regular season **and** playoffs over),
it (1) freezes each team's verified end-of-season tally onto every game of the
league missing one — so finished games keep their final record independently of
`team.record` — then (2) resets every team's `team.record` to `0-0-0`, so the next
season's upcoming games start blank again.

- **`backend/src/games/games.service.ts`** — new `finalizeFinishedSeasonRecords()`
  (season-over = no game started in `SEASON_OVER_MONTHS = 2` months; newest game per
  league via an indexed `{ league, startTimeUTC }` lookup) and private
  `_freezeSeasonRecords()` (per-phase `getSeasonFinals()` isolation, only empty
  per-game records filled). A failing league is logged without aborting the others.
- **`backend/src/teams/teams.service.ts`** — new `resetLeagueRecords(league)`: one
  `updateMany` zeroing `wins`/`losses`/`ties`/`otLosses`, returns `modifiedCount`.
- **`backend/src/cronJob/cronJob.service.ts`** — `finalizeFinishedSeasonRecords()`
  cron, `0 5 1,16 * *` (~every 15 days), guarded by `isHeavyRefreshRunning` and its
  own `isFinalizingSeasonRecords` reentrancy flag.
- **`backend/src/games/games.controller.ts`** — `POST /games/refresh/finalize-season`
  (API key) for a manual run.
- **Tests** — `games.service.spec.ts` (season-over vs still-running vs no games,
  playoff game-specific tally, one league failing), `teams.service.spec.ts`
  (`resetLeagueRecords`), `cronJob.service.spec.ts` (delegation + guards),
  `games.controller.spec.ts` (endpoint).

## Improved: upcoming ESPN games show the current team record from the database

Upcoming games previously displayed `0-0-0` when their season phase had not
started or ESPN supplied a zero pre-game tally. A game that has not started has
no meaningful pre-game record, so `applySeasonFinalRecords()` now **clears** the
per-game tally of any upcoming fixture instead of writing `0-0-0`. The reader
(`GameService._enrichGameWithTeamData()`) then falls back to `team.record` — the
team's current tally stored in the database, kept up to date by
`syncGameWithScore()` and the twice-daily records cron. Played games keep their
own game-specific records, finished seasons retain their verified final tallies,
and a phase that has not started **and is already in the past** still shows
`0-0-0`.

- **`src/utils/fetchData/espnAllData.ts`** — `applySeasonFinalRecords()` clears the
  per-game record of upcoming games (across every phase) so the DB `team.record`
  is displayed.
- **`src/utils/fetchData/espnAllData.spec.ts`** — covers an upcoming game during an
  active phase and before a phase has started, plus the unchanged played-game path.
- **`docs/utils/fetchData/espnAllData.ts.md`** and
  **`docs/games/games.service.ts.md`** — document the current-record fallback for
  upcoming games.

## Fixed: missing team palettes corrected and retained during regeneration

Updated the supplied university and professional-team palettes in both
`ColorsTeam` maps, reusing university colors across their sport-specific keys.
Added the PWHL Detroit, Hamilton, Las Vegas, and San Jose palettes. Team color
generation now preserves an existing non-placeholder palette when the database
still has no color data or the exact default placeholder, while valid database
colors can continue to update the map.

- **`src/teams/teams.service.ts`** — protects curated map values from placeholder
  database values during color-file regeneration.
- **`src/teams/tests/teams.service.spec.ts`** — covers preserving curated values
  and retaining the existing default for teams without a stored palette.
- **`docs/teams/teams.service.ts.md`**, **`docs/utils/Colors.ts.md`** — document
  color-map regeneration behavior.
- **PWHL references:** [league expansion announcement for Detroit](https://www.thepwhl.com/en/news/2026/may/06/professional-womens-hockey-league-expands-to-detroit)
  and the [ice hockey color module](https://en.wikipedia.org/wiki/Module:Sports_color/ice_hockey).

## Improved: college schedule exclusion logs identify participants

The per-team Division I filter is shared by all six college leagues. Exclusions
are deduplicated by event ID and summarized once per league with distinct-game
and affected-schedule counts, plus up to ten participant names/provider IDs.
Malformed games are counted and logged separately. Per-team fetched-game
progress and league completion summaries remain unchanged. This reduces
repeated output without changing the Division I classification or exclusion
behavior.

- **`src/utils/fetchData/espnAllData.ts`** — reports verified-D1 exclusions and
  invalid competitor records separately.
- **`src/utils/fetchData/espnAllData.spec.ts`** — checks the participant IDs and
  the separate malformed-game warning.
- **`docs/utils/fetchData/espnAllData.ts.md`** — documents the updated logs.

## Added: ESPN team schedule pagination checks

Per-team ESPN schedules are now fetched with an explicit page size and page
number. The loader follows next-page links and page metadata when present, and
checks for a further page when a response reaches the 1,000-event page size.
Overlapping events are deduplicated. If ESPN indicates another page but returns
no new events, the fetch fails explicitly instead of silently accepting a
partial schedule. When ESPN provides fewer than 1,000 events without pagination
metadata, the response is treated as complete; current ESPN team schedules
typically arrive in that single-response format.

- **`src/utils/fetchData/espnAllData.ts`** — adds `fetchESPNTeamScheduleEvents()`
  and uses it for all per-team schedule fetches, including oldies.
- **`src/utils/fetchData/espnAllData.spec.ts`** — covers page traversal,
  duplicate removal, normal single-response schedules and pagination that
  advertises a next page without making progress.
- **`docs/utils/fetchData/espnAllData.ts.md`** — documents pagination behavior.

## Improved: unverifiable opponents are cross-checked against the league roster

The fail-open introduced for unverifiable opponents (detail endpoint 404) kept every unknown id, so buy games against small D3 schools (St. Francis IL, Framingham State — persistently unknown to the detail endpoint) reappeared in D1 schedules. The verification now degrades in three steps: detail endpoint → league roster (`teams?limit=1000`, which also carries `groups`) → fail-open only when both ESPN sources are unreachable. An id absent from a **successfully fetched** roster is treated as non-D1 (no D1 program of a college league is unknown to both ESPN sources) and its games are excluded with proof; a D1 program only the roster knows (recent programs such as Little Rock) is kept.

- **`src/utils/fetchData/espnAllData.ts`** — `getLeagueTeamGroups()`: the league roster as an id→groups map, cached six hours, failed fetches remembered for 60s (no storm during an outage), `null` when unavailable. `isD1ScheduleTeam()` consults it whenever the detail fetch is inconclusive, and `resetESPNDivisionCachesForTests()` clears the module-level caches for the spec.
- **`src/utils/fetchData/espnAllData.spec.ts`** — new cases: roster keeps a D1 opponent unknown to the detail endpoint, roster excludes ids it does not list and ids it lists as non-D1, fail-open only when the roster itself is unreachable; caches reset per test.
- **`docs/utils/fetchData/espnAllData.ts.md`** — documents the three-step verification.

## Fixed: unverifiable college opponents no longer abort the whole league refresh

The Division-1 schedule verification threw
`[Schedule] Cannot verify Division I status for <league> team <id>: ESPN did not
return a group parent.` whenever ESPN's per-team detail endpoint could not
confirm a team's division. That path is reached while checking **opponents**
(they are verified directly against ESPN when they are not in the local roster),
and the detail endpoint legitimately answers HTTP 404 for ids it does not know —
small D3 schools (St. Francis IL, Framingham State) or programs too recent for
the endpoint (Little Rock). A single such opponent aborted the ENTIRE league
refresh ("refusing to return a partial league schedule"), losing every valid
schedule of that league (observed on NCAAF and NCAAB).

- **`src/utils/fetchData/espnAllData.ts`** — `isD1ScheduleTeam()` no longer
  throws when ESPN cannot verify a team: it fails open (keeps the team/game —
  the same rule as `isD1Groups()`, never dropped without positive proof of
  non-D1), logs a `[Schedule] … ESPN returned no group parent; assuming
  Division I (fail-open)…` warning, and does NOT cache the unverifiable verdict
  so the next refresh can re-verify it. Verified verdicts keep the six-hour
  cache. `getTeamRecord()` now reports failures explicitly (`fetchFailed: true`
  for non-2xx or team-less payloads and network errors) so a fetch failure can
  be told apart from "the payload has no groups". Games with a **provably**
  non-D1 opponent are still excluded, and incomplete schedule payloads still
  fail the league refresh explicitly. Covers all four parent-id college leagues
  (NCAAF, NCAAB, WNCAAB, NCCABB); NCAAMH/NCAAWH keep their allowlist behavior
  (no fetch, no throw).
- **`src/utils/fetchData/espnAllData.spec.ts`** — exports `isD1ScheduleTeam()`
  and adds a regression suite: fail-open without caching on detail 404 /
  network error / group-less payload, six-hour caching of verified verdicts,
  allowlist leagues never calling ESPN, a league refresh surviving a 404
  opponent, and provably non-D1 opponents still excluded without aborting.
- **`docs/utils/fetchData/espnAllData.ts.md`** — documents the fail-open
  verification behavior.

## Fixed: ESPN schedules verify Division I teams and reject incomplete refreshes

College game refreshes previously trusted the locally stored team list, so stale
non-D1 teams could still be queried in both the current-season and oldies paths.
ESPN's schedule endpoint also allowed an unavailable or invalid response for one
season type to be treated like a successful empty calendar, risking partial
refreshes.

- **`src/utils/fetchData/espnAllData.ts`** — schedule crawls now verify every
  stored college team against ESPN's division metadata before requesting its
  calendar. NCAAMH and NCAAWH use explicit D1 allowlists because ESPN does not
  expose reliable division metadata for those leagues. Every opponent is also
  verified, so D1-vs-non-D1 fixtures are excluded while valid D1 opponents
  missing from the local roster can still be included. Verified divisions are
  cached for six hours. Missing or invalid schedule payloads now fail the league
  refresh instead of being mistaken for an empty schedule; this protects both
  normal refreshes and add-missing-only oldies imports from partial data.
- Historical requests with an explicit season keep that season's full schedule.
  Normal forced refreshes retain the existing 300-day-and-future date window.
- **`src/utils/fetchData/espnAllData.spec.ts`** — covers NCAAWH's D1 allowlist
  and ensures non-D1 teams are skipped before their schedules are requested.
- **`src/teams/teams.service.ts`** — extends stale non-D1 team cleanup to both
  college hockey leagues, so stored non-D1 team rows can be removed on roster
  refresh and the existing game-cascade cleanup can remove their old fixtures.
- **`src/teams/tests/teams.service.spec.ts`** — covers stale-team cleanup for
  NCAAMH and NCAAWH.
- **`src/games/games.service.ts`** — cascades queued non-D1 team cleanup during
  add-missing-only oldies runs too, so stale historical fixtures are removed.
- **`src/games/tests/games.service.spec.ts`** — provides the team-purge queue
  used by refresh-path tests.
- **`docs/utils/fetchData/espnAllData.ts.md`** — documents the schedule-level
  division verification and incomplete-response behavior.
- **`docs/teams/teams.service.ts.md`** — documents hockey roster cleanup.
- **`docs/games/games.service.ts.md`** — documents oldies purge cascading.

## Improved: ESPN university logo fallbacks inspect all available logo variants

ESPN university team payloads can include several logo objects with different `rel` labels, and
their array order is not guaranteed to stay consistent. Logo resolution preserves the existing
`logos[2]`, `logos[0]`, and `team.logo` preferences, then tries recognized ESPN relation variants
and any remaining non-empty logo URL before falling back to the local university map.

- **`src/utils/fetchData/espnAllData.ts`** — adds `getESPNTeamLogo()` and uses it for roster
  discovery, historical scoreboard discovery, and game normalization.
- **`src/utils/fetchData/espnAllData.spec.ts`** — verifies preferred order, alternate relations,
  arbitrary fallback URLs, and empty payload behavior.

## Fixed: records are isolated by preseason, regular season, and playoffs

ESPN schedule requests retain the `seasontype` for every event, and historical record normalization
runs independently for preseason, regular season, and playoffs. HockeyTech pre-season, regular
season, and playoff feeds use their separate `season_id`s; NHL historical schedules are replayed by
their `gameType`. A phase with no completed game displays `0-0-0`; completed preseason and
regular-season games receive that phase's verified final tally. Playoff records stay attached to
their individual games. Series progression (such as “CHI leads 2-0”) remains in the separate
`seriesSummary` / `seriesStatus` fields and is never written into the record fields. Oldies backfill
follows the same phase rules and never copies a later playoff record onto an earlier game.

- **`src/utils/fetchData/espnAllData.ts`** — tags scoreboard/team-schedule events with season type and
  applies phase-specific zero, in-progress, final, and playoff record behavior.
- **`src/utils/fetchData/hockeyData.ts`** — separates PWHL phase standings/replays and calculates
  NHL historical records independently from `gameType` schedule results.
- **`src/games/games.service.ts`** — backfills only verified preseason/regular-season finals and
  uses each game's own record for playoff backfills; series status remains separate from team records.
- Added coverage for separate phase totals, unstarted phases, and playoff record progression.

## Fixed: PWHL historical game records no longer reuse the current team record

The oldies recovery now corrects historical PWHL game records from HockeyTech standings for each
game date's regular season, falling back to a replay of that season's schedule. ESPN-backed oldies
already obtain and normalize each completed season's final records from the ESPN team schedules;
the same oldies insert/update comparison rewrites stale stored values when they differ.
`syncGameWithScore()` also previously could replace a supplied PWHL season-specific value with the
team's current tally and write that historical tally back to `team.record`.

- **`src/games/games.service.ts`** — PWHL oldies fetches retrieve records once per season and apply
  them before oldies inserts or corrects stored games. Completed-season PWHL records supplied with
  a score are persisted on that game as-is and are not written to the current team record.
- **`src/utils/fetchData/hockeyData.ts`** — game scores request standings with the date-resolved
  regular-season `season_id` and calculate a season-specific fallback from that schedule. Standings
  without an explicit `season_id` resolve the current or most recently completed regular season by
  date, rather than relying on feed order.
- Added regression tests for PWHL standings/replay batch recovery, PWHL and ESPN oldies updates,
  distinct date-to-season record selection, and current standings resolution.

## Fixed: Olympic team selections include hockey and basketball across screens

Team ids in the Olympic aggregate leagues are sport-specific even when the country and gender
are the same. `GameService` now expands a selected Olympic id to both hockey and basketball ids
for upcoming/history game filters and closest-date lookups, retaining the country and gender but
not filtering by sport. Empty upcoming lookups refresh the
correct aggregate league (`OLYMPICS-MEN` or `OLYMPICS-WOMEN`) rather than the invalid `OLYMPICS`
prefix. Regression tests cover both the date-range filter and closest-date query.

Updated `src/games/games.service.ts`, `src/games/tests/games.service.spec.ts`, and
`docs/games/games.service.ts.md`.

## Fixed: men's college hockey (NCAAMH) now keeps only the 64 true D1 programs

### Problem

The D1 filter trusted ESPN's per-team `groups.parent.id`. For men's college hockey that marker is
worthless: **every** NCAAMH team — D1, D3 and Canadian U-Sports alike (Adrian, Middlebury, SUNY
Cortland, Laurentian, UW-Eau Claire…) — reports `groups.parent.id = "51"`, and `groups.isConference`
has false positives too (Findlay, Wayne State, St. Olaf, Post, Saint Anselm…). So `parent.id = 51`
admitted 107 "D1" teams when only **64** actually play Division-1 hockey. Those non-D1 programs leaked
into the roster and the schedule.

### Fix

- **`backend/src/utils/fetchData/espnAllData.ts`** — removed `[CollegeLeague.NCAAMH]: ['51']` from
  `D1_PARENT_IDS` and added an exported **`NCAAMH_D1_TEAMS`** `ReadonlySet<string>` of the 64 D1
  programs (grouped by conference: Big Ten, NCHC, Hockey East, ECAC, CCHA, Atlantic Hockey, plus the
  D1 independents). `isD1Groups(leagueName, groups, teamAbbrev?)` now delegates NCAAMH to that
  allowlist — a team is kept only when its ESPN abbreviation is listed — while every other college
  league keeps using the parent-id test. Fail-open is preserved: a team with no `groups` info **and**
  no abbreviation (transient detail-fetch failure) is still kept, never dropped on a network error.
  `getESPNTeams()` now passes `team.abbrev` into the check.
- **`backend/src/utils/fetchData/espnAllData.spec.ts`** — new `describe('isD1Groups')` block: parent-id
  leagues unchanged, NCAAMH allowlist keeps D1 / drops known D3 & U-Sports programs, asserts the set
  size is exactly 64, and covers the transient-failure keep.
- **`frontend/constants/Teams.tsx`** — regenerated the `NCAAMH-` block to match: dropped the 44 non-D1
  codes, kept the 64 D1 ones (Miami OH `M-OH` is present). This file is only consumed by the favorites
  modal (`TeamsEnum`) and the id→display-name map; D1 filtering itself happens backend-side in
  `getESPNTeams()`/`isD1Groups()`, but the constant had gone stale from before the filter existed.
- Verified live against ESPN: the D1 allowlist matches the six conference group ids (52/53/54/59/61/62/63).

### Files

- `backend/src/utils/fetchData/espnAllData.ts` — `NCAAMH_D1_TEAMS`, NCAAMH branch of `isD1Groups()`, `D1_PARENT_IDS` (NCAAMH removed), `getESPNTeams()` call site.
- `backend/src/utils/fetchData/espnAllData.spec.ts` — `isD1Groups` regression tests.
- `frontend/constants/Teams.tsx` — NCAAMH block regenerated to the 64 D1 programs.
- `backend/docs/utils/fetchData/espnAllData.ts.md` — this entry.

## Fixed: missing Olympic country logos now fall back to flags for both genders

- **`backend/src/utils/fetchData/espnAllData.ts`** — added a generic ESPN country-flag fallback for Olympic team abbreviations when scoreboard/roster payloads omit logos. It strips optional gender suffixes (`-M`/`-W`), so countries represented in both men's and women's competitions resolve to the same flag. Direct ESPN logo fields remain preferred.
- Applied the fallback during team roster mapping, historical Olympic participant discovery, and game normalization.
- **`backend/src/games/games.service.ts`** — legacy stored games with empty logo fields now receive the same fallback during response enrichment.
- Verified ESPN flag image endpoints for KOR, CHN, FIN, JPN, ROC, and RUS; added tests for gender variants and non-Olympic safety.

## Added: per-team game schedule and league refresh completion logs

- **`backend/src/utils/fetchData/espnAllData.ts`** — all ESPN-backed league refreshes now log how many games were fetched for each team and a league summary of team schedules and distinct matches.
- **`backend/src/utils/fetchData/hockeyData.ts`** — NHL and PWHL schedule refreshes emit the same per-team and league-level counts.
- **`backend/src/games/games.service.ts`** — after saving games and cleanup, logs the final distinct fetched-game count and saved/upserted document count.
- The separate `[fetchGamesScores] Skipping cascaded teams/leagues updates...` message is still expected during a manual refresh; it belongs to the concurrent score-recovery cycle, not the league schedule fetch.

## Fixed: Olympic league-calendar slugs in `getLeagueConfig` returned ESPN 400

### Problem

`getLeagueConfig()` (`backend/src/utils/utils.ts`) returned broken ESPN identifiers for the Olympic
aggregates, and those `sport`/`league` values feed `fetchLeagueDates()`'s `scoreboard` request:

- **Winter** branch: `sport: 'hockey'` + `league: 'olympics.men'` → **400 Bad Request**.
- **Summer** branch: `sport: 'basket'` (typo — ESPN expects `basketball`) + `league: 'olympics.men'`
  → **400 Bad Request**.

So `fetchLeagueDates()` never obtained a calendar for the Olympics and always fell back to the
hard-coded month windows.

**Root cause:** invalid ESPN slugs. The valid ones (verified live) are `olympics-mens-ice-hockey` /
`olympics-womens-ice-hockey` (hockey) and `mens-olympics-basketball` / `womens-olympics-basketball`
(basketball) — the same endpoints `leagueConfigs` uses.

### Fix

- **`backend/src/utils/utils.ts`** — `getLeagueConfig()` now returns a valid per-sport slug for each
  Olympic branch (hockey vs basketball, men vs women) instead of the shared `olympics.men`/
  `olympics.women`, and fixes the `basket` → `basketball` typo. Season boundaries
  (`startSeason`/`endSeason`/`endPlayoffs`) are unchanged, so `isCurrentSeason`, `isPlayoffsPeriod`
  and `getCurrentSeasonYears` keep working exactly as before.
- **`backend/src/utils/utils.spec.ts`** — updated the assertions that expected the old broken values
  and added a regression test asserting every Olympic combination produces a valid scoreboard URL.



### Problem

The oldies recovery for `OLYMPICS-MEN` / `OLYMPICS-WOMEN` logged:

```
[ESPN] Skipping 400 Bad Request non-JSON for
.../basketball/olympics-mens-basketball/scoreboard?dates=2024&limit=1000&page=1
— body preview: {"code":400,"message":"Failed to get events endpoint."}
```

so no Olympic basketball game was ever recovered (the crawl silently returned nothing).

**Root cause:** the ESPN league slugs for Olympic basketball were spelled `olympics-mens-basketball` /
`olympics-womens-basketball`. ESPN rejects that word order with a `400` regardless of query params —
the valid slugs are `mens-olympics-basketball` / `womens-olympics-basketball` (the words are swapped).

### Fix

- **`backend/src/utils/fetchData/espnAllData.ts`** — corrected the two `leagueConfigs` entries used by
  both the per-team scoreboard fetch and the `getOlympicSeasonTeams()` oldies discovery:
  `olympics-mens-basketball` → `mens-olympics-basketball`, `olympics-womens-basketball` →
  `womens-olympics-basketball`. (The Olympic hockey slugs were already correct and are unchanged.)
- **`backend/src/utils/fetchData/espnAllData.spec.ts`** — added a regression test asserting every
  basketball scoreboard request uses a valid `(mens|womens)-olympics-basketball` slug and never the
  rejected `olympics-(mens|womens)-basketball` one.



### Problem

The same Las Vegas PWHL team appeared with two different abbreviations depending on the feed: `VEG`
on a pre-season game and `VGS` on a regular-season game, so the team-name lookup, colors, favourites
and record tally all disagreed for what is one and the same team.

**Root cause:** the HockeyTech feed is internally inconsistent about the Las Vegas team — the
`teamsbyseason` feed and the **pre-season** schedule use `VEG`, while the **regular-season** schedule
and its standings use `VGS` (and `LV` has appeared too). Every consumer built `homeTeamId` /
`homeTeamShort` directly from the raw `home_team_code` / `visiting_team_code`, so the alias leaked
straight through into the team id.

### Fix

Canonical code is **`VGS`** (the regular-season reference, i.e. the feed with the most games).

- **`backend/src/utils/fetchData/hockeyData.ts`** — added `normalizePWHLCode()` with a
  `PWHL_CODE_ALIASES` map (`VEG → VGS`, `LV → VGS`) and applied it at every read site: the teams
  feed, the standings feed, the per-team schedule filter, `getPWHLTeamschedule()`,
  `applyPWHLHistoricalRecords()` and `getPWHLScores()`. All feeds now fold onto the canonical `VGS`.
- **`backend/src/utils/ColorsTeam.ts`** and **`frontend/constants/ColorsTeam.tsx`** — Las Vegas
  colors moved from `PWHL-VEG` to the canonical `PWHL-VGS`; the stray, never-referenced `PWHL-LV`
  duplicate in the frontend was removed so `PWHL-VGS` is the single source of truth.
- **`frontend/constants/Teams.tsx`** — the Las Vegas display name moved from `PWHL-VEG` to
  `PWHL-VGS`.
- **`backend/src/utils/fetchData/hockeyData.spec.ts`** — added a regression suite asserting the
  teams feed and a pre-season `VEG` schedule both resolve to `PWHL-VGS`.



- **`backend/src/utils/fetchData/espnAllData.ts`** — Olympic oldies scans the selected season's scoreboard for each sport in an aggregate league, discovering past participants even when absent from the current roster. Aggregate schedules route each team only to its own sport. Normalized ESPN games retain the source home/away team IDs.
- **`backend/src/games/games.service.ts`** — oldies upserts missing teams referenced by imported games as `isActive: false`, including retired teams such as the Arizona Coyotes. Olympic scoreboard discoveries are also stored inactive before the schedule crawl. Existing team records are not overwritten.
- **`backend/src/teams/teams.service.ts`** — provider teams in the current roster are explicitly marked active again.
- **`backend/src/games/schemas/game.schema.ts`** — games can persist optional ESPN team IDs for later historical team recovery.
- No new team-schema field is needed: the existing `isActive` field already excludes inactive teams from generated frontend team choices and favorites.

## Fixed: flood of `[ESPN] Skipping 403 Forbidden` during oldies recovery — ESPN Akamai bot-block is now retried, not dropped

### Problem

The "Oldies" recovery (`POST /games/refresh/oldies?year=...&league=...`) logged a wall of identical
errors and silently lost games, e.g.:

```
[Oldies] Fetching league WNCAAB for the year 2021...
Data for WNCAAB is stale. Refreshing in background...
[ESPN] Skipping 403 Forbidden non-JSON for .../womens-college-basketball/teams/2193/schedule?seasontype=2&season=2021 — body preview: <HTML>...Access Denied...
[ESPN] Skipping 403 Forbidden non-JSON for .../teams/2197/schedule?seasontype=1&season=2021 — ...
... (one line per team × 3 season types)
```

**Root cause:** ESPN sits behind **Akamai**. A single request returns `200` (verified), but a
burst — and the oldies crawl fires **hundreds** of `teams/{id}/schedule` calls back-to-back
(~350 D1 teams × 3 `seasontype` values × several years) — is answered with a transient
**HTTP 403 "Access Denied" HTML page**. That 403 is functionally a **soft rate-limit / bot-block**,
not a real "team not found". `fetchJsonOrNull()` only retried a `429`; it treated `403` as terminal,
so it just logged a warning and returned `null`, **dropping that team's games for the whole run** and
emitting one log line per blocked team (the flood).

### Changes

- **`backend/src/utils/fetchData/espnAllData.ts`**
  - `fetchJsonOrNull()` — `403` is now retried exactly like `429`: both are considered transient and
    retried up to `ESPN_MAX_RETRIES` (2) times with exponential backoff (`500ms`, `1000ms`), honouring
    the `Retry-After` header when present and capping the wait at 15 s. A genuine non-retryable status
    (e.g. `404`) still fails open immediately. This recovers the games instead of dropping them.
  - The `[ESPN] Skipping …` warning is **throttled** (`ESPN_SKIP_LOG_EVERY = 25`): the first skip is
    logged in full, then only every 25th, so a large blocked crawl no longer floods the console.
  - `fetchWithTimeout()` now sends a browser-like `User-Agent` + `Accept`
    (`ESPN_DEFAULT_HEADERS`) so Akamai does not classify the request as a bot.
  - `getTeamsSchedule()` inserts a small pacing gap (`ESPN_TEAM_BATCH_DELAY_MS = 120`) between the
    concurrency-2 team batches, keeping the request rate under Akamai's threshold to avoid tripping
    the block in the first place.
- **`backend/src/utils/fetchData/espnAllData.spec.ts`** — `fetchJsonOrNull` suite rewritten around the
  new behaviour: retries transient 403/429 and returns JSON once lifted, fails open immediately on 404,
  gives up (`null`) after exhausting retries on a persistent 403, throttles the skip warning, and still
  throws on a network-level failure. Uses Jest fake timers (`advanceTimersByTimeAsync`) so the backoff
  waits resolve instantly.
- **`backend/docs/utils/fetchData/espnAllData.ts.md`** — documents the transient-403 handling, the
  throttled skip warning, the browser-like default headers, and the crawl pacing.

## Fixed: dependency vulnerabilities (non-breaking `npm audit fix`) + mongoose driver type bump

`npm audit fix` (no `--force`, so no breaking semver bumps of our own deps) removed the **1 critical** advisory and several highs: **79 → 63 vulnerabilities (4 low, 18 moderate, 41 high)**. The critical was `proxy-addr <2.0.8` (IP-spoofing via IPv4-mapped IPv6 trust subnet, CVSS 9.1), pulled in transitively through `@nestjs/platform-express` → `express`; it is now gone. Transitive `mongodb` (`6.14.2 → 6.20.0`) and `mongoose` (`8.9.5 → 8.24.5`) were also refreshed.

The newer `mongodb` driver changed the `MongoClient` type, which no longer overlaps with Mongoose's `FlattenMaps<MongoClient>`. That broke one lean-query cast in `games.service.ts`:

- **`backend/src/games/games.service.ts`** — the `.lean().exec()` result in the form/recent-games query is now cast via `as unknown as Array<Partial<Game>>` (previously `as Array<Partial<Game>>`). Type-only change, no runtime impact; `npx tsc --noEmit` is clean and `games.service.spec.ts` (93 tests) still passes.

### Remaining advisories

The remaining 63 are mostly in **devDependencies** (jest, ts-jest, `@typescript-eslint`, ts-loader, `@nestjs/cli`, brace-expansion…) that do not run in production. The two prod-relevant ones left are `@nestjs/platform-express` (fixed only in a breaking v12) and a couple of transitive highs whose non-breaking fix is not yet available — address them when upgrading NestJS to v12.

### Test runner note

`npm test` / `test:watch` / `test:cov` run through `backend/scripts/run-jest.js`, a wrapper that strips the Console Ninja loader from `NODE_OPTIONS`/`PATH` before spawning Jest (that hook dumped ~250 MB of output per run and crashed VS Code). Keep that file under version control.

## Fixed: oldies recovery finished in ~1 second fetching nothing, because an unrelated refresh blocked every step

### Problem

`POST /games/refresh/oldies` reported a full, successful run while doing no work at all:

```
[Oldies] progress: 99% (142/144) — last: OLYMPICS-MEN 2025
Skipping getLeagueGames for OLYMPICS-MEN because another manual refresh is in progress.
[Oldies] progress: 100%, (144/144) — last: OLYMPICS-MEN 2025
[Oldies] History data recovery completed!
```

Every one of the ~144 league × year steps hit the cross-league bail-out in `getLeagueGames()`
and returned immediately. The cause is the shape of that guard: it is keyed on
`manualRefreshInProgress`, and **one** foreign league holding the flag is enough to skip a step of
**any** league — so a single unrelated refresh turned the whole run into a no-op that still ended
with `completed — no new games were added (all years already up to date)`.

Two ways the flag got stuck:
- the **league rotation cron** (`refreshLeaguesOneByOne`) called `getLeagueGames({ league })`, i.e.
  with `skipCascade` left at its default `true` — so an *automatic* refresh claimed the *manual*
  lock for its whole duration;
- **two overlapping `getOldiesGames()` runs** poisoned each other, since each step marks its own
  league as a manual refresh.

The `[Oldies] Capacity purge throttled ...` message that appears next to these logs is a red
herring: it only skips the month **delete**, never the step's fetch.

### Changes

- **`backend/src/games/games.service.ts`**
  - `getLeagueGames()` — new `ignoreOtherManualRefresh` option (default `false`). Oldies passes
    `true` so its steps are never skipped by an unrelated refresh. Safe because the run walks the
    leagues strictly one at a time and only *adds* missing games (`addMissingOnly: true`), so the
    same-league `isFetchingGames[league]` guard already prevents the only real conflict.
  - `getOldiesGames()` — new `isOldiesRunning` overlap guard: a second concurrent run logs
    `[Oldies] Skipping: another history recovery is already in progress.` and returns without
    touching a league, instead of both runs no-oping each other. The body moved to the private
    `_runOldiesRecovery()`; the flag is released in a `finally` so a throwing run can never leave
    it stuck and block every future recovery.
- **`backend/src/cronJob/cronJob.service.ts`** — `refreshLeaguesOneByOne()` now passes
  `skipCascade: false`: the rotation is automatic and must not hold the manual-refresh lock.
- **`backend/src/games/tests/games.service.spec.ts`** — 4 new tests: the bypass flag is forwarded;
  every step still runs while another league holds the manual lock; a second overlapping recovery
  is refused; the overlap guard is released when the run throws.
- **`backend/src/cronJob/tests/cronJob.service.spec.ts`** — rotation assertions now expect
  `skipCascade: false`, plus a new test locking in that the cron does not claim the manual lock.
- **`backend/docs/games/games.service.ts.md`** — documented the overlap guard, the bypass, and
  clarified that the purge throttle skips the delete only.

### Note for operators

A recovery that truly fetched nothing is now visible in its own log line instead of being reported
as "all years already up to date". If you still see `[Oldies] Skipping: another history recovery is
already in progress.`, an earlier `POST /games/refresh/oldies` or `POST /games/refresh/allOldies` is
still running — wait for it rather than starting another.

## Fixed: oldies runs no longer purge a month on every league × year step

### Problem

During a `getOldiesGames()` recovery, the disk sat just above the threshold (e.g. 499MB / 512MB = 97.5% vs the 97% `DISK_USAGE_THRESHOLD`) and the logs showed the **same oldest month (`2016-11`) purged over and over** — once per step, across up to ~144 steps (16 leagues × 9 seasons):

```
[Oldies] progress: 37% — NHL 2024  → Capacity purge after NHL 2024: removed 7 games from 2016-11
[Oldies] progress: 38% — NHL 2025  → Capacity purge after NHL 2025: removed 10 games from 2016-11
[Oldies] progress: 39% — NWSL 2017 → Capacity purge after NWSL 2017: removed 3 games from 2016-11
```

Two compounding causes:
- `forceCapacityCheck` defaults to `true`, so the per-step check bypasses the 1-hour `CHECK_INTERVAL_MS` guard **and** invalidates the 60s disk-usage cache → it re-measures and purges on **every** step.
- Deleting a month does not immediately reclaim WiredTiger storage (`dataSize` stays ~450MB) while the oldies backfill keeps re-inserting early-season games whose `gameDate` falls in the oldest month — so usage never drops below the threshold and the next step purges again.

The existing `FORCED_PURGE_MIN_INTERVAL_MS` (60s) anti-wipe floor only guarded the no-space path (`handleNoSpaceError`), not the oldies loop, so a long recovery could delete many months of history in a tight cascade.

### Changes

- **`backend/src/games/games.service.ts`**
  - new field **`lastOldiesForcedPurgeAt`** tracking the last forced purge issued from inside `getOldiesGames()`.
  - the per-step capacity check in the `getOldiesGames()` `finally` block now applies the **same `FORCED_PURGE_MIN_INTERVAL_MS` (60s) floor** before calling `purgeOldestMonthIfNeeded()`. Steps inside the cooldown log `[Oldies] Capacity purge throttled after <LEAGUE> <year>: a forced purge ran <n>s ago (next allowed in ~<n>s).` and skip the delete, so space is still freed promptly (about once a minute) without a month-per-step wipe. This floor is independent from the no-space path (`lastForcedPurgeAt`), which is unchanged.
- **`backend/src/games/tests/games.service.spec.ts`** — new test `should throttle forced capacity purges to one per FORCED_PURGE_MIN_INTERVAL_MS across steps`: a multi-step run (no explicit year) triggers exactly **one** forced purge despite many league × year steps.
- **`backend/docs/games/games.service.ts.md`** — documented the per-step purge rate limit under `getOldiesGames()`.

### Note for operators

If disk usage is stuck near the threshold, the real lever is capacity, not purge frequency: the oldies backfill legitimately re-adds historical months. Consider a larger cluster or lowering `maxYearBeforeDelete` so oldies does not re-populate the very months the purge keeps deleting.

## Changed: `getOldiesGames` now iterates years from oldest to most recent

### Problem

When called without a `year` param, `getOldiesGames()` built its `years` list from
`currentYear - 1` down to the oldest allowed year (most recent → oldest). The desired order is the
opposite: start with the oldest season and move toward the most recent one.

### Changes

- **`backend/src/games/games.service.ts`** — `getOldiesGames()`: the default loop now runs
  `for (let y = minYear + 1; y <= currentYear - 1; y++)`, so seasons are fetched oldest → most
  recent. The set of years is unchanged (still excludes the in-progress current year); only the
  iteration order flips.
- **`backend/src/games/tests/games.service.spec.ts`** — the "only list years where games were
  actually added" test now expects the **oldest** year (`currentYear - maxYearBeforeDelete + 1`) to be
  processed first, instead of `currentYear - 1`.
- **`backend/docs/games/games.service.ts.md`** — documented the oldest → most recent order.

## Changed: inserting games when the DB is full now forces a rate-limited one-shot purge and retries once

### Problem

`executeWithCapacityGuard()` already wrapped `create()` / `update()`, but on a MongoDB "no space
left" error it only called `handleNoSpaceError()` (which purged) and then **re-threw** — it never
retried. Worse, the purge it triggered went through the throttled path in practice: a "no space"
error means the DB is full *right now*, yet the retry that would have used the freed space did not
exist. The result: during an insert / oldies run that hit a full disk, the failing `create()` threw
and the match (and, in a loop, the rest of the batch) was lost until a human intervened.

### Solution

- `backend/src/games/games.service.ts` — `executeWithCapacityGuard()` now **retries the operation
  once** after a successful purge before re-throwing. `handleNoSpaceError()` forces the purge via
  `purgeOldestMonthIfNeeded(force = true)` (bypasses the 1-hour `CHECK_INTERVAL_MS` guard and the
  60s disk-usage cache so the decision uses a fresh measurement); because a no-space error is
  authoritative, if that forced check still reports `action: 'none'` it falls back to a direct
  `purgeOldestMonth()`. It returns `true` only when at least one month was actually deleted, and
  that boolean drives the single retry. If the retry still fails, the original error is re-thrown.
  No manual `POST /games/capacity/check` is needed — the failed insert triggers the purge itself.
- **Rate-limited to protect the data (anti-wipe safeguard).** A forced purge bypasses the hourly
  guard, so a new `FORCED_PURGE_MIN_INTERVAL_MS` (60s) floor caps forced purges to **one per
  minute**. `lastForcedPurgeAt` records the last forced purge; a no-space error arriving within the
  1-minute window skips the purge and re-throws the error instead of deleting another month. This
  prevents a tight insert loop whose disk stays full from purging a month on every failed write and
  deleting the whole history within seconds. Between purges the caller fails loudly rather than
  cascading deletions.
- `backend/src/games/tests/games.service.spec.ts` — 5 new tests under
  `describe('create: capacity guard (no-space retry)')`: purges + retries and succeeds; does not
  retry when the error is not a no-space error; forces the purge (`purgeOldestMonthIfNeeded(true)`)
  and falls back to a direct purge when the forced check reports `none`; re-throws when nothing can
  be purged; and **does not purge again within `FORCED_PURGE_MIN_INTERVAL_MS`** (the second no-space
  error inside the 1-minute window does not trigger a second purge).
- Docs: `backend/docs/games/games.service.ts.md` — `create()` section documents the no-space retry
  and the 1-minute forced-purge floor.

## Removed: `backend/src/utils/Teams.tsx` pending-teams file and its logic

### Problem

The hand-maintained pending-teams file (`backend/src/utils/Teams.tsx`) existed because team discovery
could silently miss university teams: `getESPNTeams()` was truncated to ~50 teams by ESPN pagination.
With the `?limit=1000` fix plus the Division-1-only filter, a plain `POST /teams/refresh` now
discovers the complete D1 college roster automatically, so the file no longer had a reason to exist —
it only accumulated stale or never-addable entries (non-D1 schools blocked by the filter, `uniqueId`
mismatches such as `NCCABB-S ALA`).

### Solution

- **Deleted** `backend/src/utils/Teams.tsx`.
- **`TeamService`** — removed `pendingTeamsFilePath`, `readPendingTeams()`, `writePendingTeams()`,
  `prunePendingTeamsFile()` (and its call at the end of `getTeams()`) and
  `addPendingTeamsOfLeague()`. Team discovery is now `getESPNTeams()` alone.
- **`GameService._fetchUniqueGames()`** — no longer calls `addPendingTeamsOfLeague()` before a
  league fetch.
- **`espnAllData.ts`** — removed the `resolveESPNLeagueKeys()` / `getESPNLeagueKeyForTeamId()`
  helpers (they existed only to select pending entries).
- Note: `frontend/constants/Teams.tsx` (generated app constants used by `FavModal`) is a different
  file and is untouched.

### Files

- `backend/src/utils/Teams.tsx` — deleted.
- `backend/src/teams/teams.service.ts` — pending-file logic removed.
- `backend/src/games/games.service.ts` — `addPendingTeamsOfLeague()` call removed.
- `backend/src/utils/fetchData/espnAllData.ts` — league-key helpers removed.
- `backend/docs/teams/teams.service.ts.md`, `backend/docs/games/games.service.ts.md`,
  `backend/docs/utils/fetchData/espnAllData.ts.md` — this entry.

## Added: college rosters are Division-1-only (filter + purge + game cascade)

### Problem

ESPN's `GET {sport}/{league}/teams` returns every program it tracks, including
Divisions 2/3 (e.g. `NCAAF` returned 763 teams instead of ~260 D1 programs).
Those non-D1 teams were stored and their D1-vs-D2 fixtures polluted the D1
record, while the pending file kept shrinking around the wrong perimeter.

### Solution

- **`espnAllData.ts`** — `D1_PARENT_IDS` maps each college league to its D1
  parent group id(s) as exposed by ESPN's per-team detail endpoint
  (`groups: { id, parent: { id } }`): NCAAF `80/81` (FBS+FCS, both D1),
  NCAAB/WNCAAB `50`, NCCABB `27`, NCAAMH `51`. `isD1Groups()` tests the parent
  id only (`isConference` is unreliable — ESPN sets it to `false` for
  legitimate D1 teams such as every NCCABB team). NCAAWH is excluded (ESPN
  exposes no marker there). `getESPNTeams()` drops non-D1 teams, fail-open
  (a team whose detail fetch fails is kept, never dropped on a network error).
- **`TeamService.purgeNonD1Teams(league, espnTeams?)`** — deletes stored teams absent from
  the D1-filtered ESPN roster; reuses the caller's just-fetched roster when passed (no
  second ESPN round-trip). Never deletes on an empty ESPN roster (outage
  guard), never deletes `HistoricalTeams` or `isActive === false` teams.
  Called from `getTeams()` per league (only when ESPN returned a non-empty D1
  roster); deleted ids are queued in `lastPurgedNonD1Ids`.
- **`GameService._deleteGamesOfPurgedTeams(league)`** — cascades the purge to
  games (pulled via `takeLastPurgedNonD1Ids(league)`, which drains only that
  league's prefix so every league cascades its own purge instead of the first
  refresh consuming the whole queue — no circular dependency):
  deletes games whose `teamSelectedId`/`homeTeamId`/`awayTeamId` matches a
  purged id, removing both the non-D1 rows and the D1-side twin of D1-vs-D2
  fixtures. Runs in `getLeagueGames()` before `_deleteUnlinkedTeams()`.

### Files

- `backend/src/utils/fetchData/espnAllData.ts` — `D1_PARENT_IDS`, `isD1Groups()`, D1 filter in `getESPNTeams()`.
- `backend/src/teams/teams.service.ts` — `purgeNonD1Teams()`, league-scoped `takeLastPurgedNonD1Ids()`, purge call in `getTeams()`.
- `backend/src/games/games.service.ts` — `_deleteGamesOfPurgedTeams()` + call in `getLeagueGames()`.
- `backend/docs/utils/fetchData/espnAllData.ts.md`, `backend/docs/teams/teams.service.ts.md`, `backend/docs/games/games.service.ts.md` — this entry.

## Fixed: ESPN team discovery was truncated to ~50 teams (missing most of the roster)

### Problem

`getESPNTeams()` fetched `GET {sport}/{league}/teams` **without a `limit`**. ESPN paginates that
endpoint and, with no `limit`, silently returns only the **first ~50 teams** of the league. As a
result the whole roster was never discovered: for `NCAAB` only ~130 teams reached the database
instead of the full 362 (e.g. `NCAAB-AKR` Akron was absent even though ESPN still serves it as
`isActive: true`). The same silent truncation applied to the college scoreboard fallback.

### Solution

- `leaguesData[*].fetchTeam` is now `` `${teamBase}?limit=1000` `` so a single request returns the
  whole roster (NCAAB: 363 teams, Akron included).
- The `CollegeLeague` scoreboard fallback URL also carries `&limit=1000`.
- A manual `POST /teams/refresh` now repopulates the full catalog and the pending-file prune removes
  every team that reached the database from `backend/src/utils/Teams.tsx`.

### Files

- `backend/src/utils/fetchData/espnAllData.ts` — `fetchTeam` / scoreboard fallback URLs.
- `backend/docs/utils/fetchData/espnAllData.ts.md` — this entry.

## Added: pending teams of `Teams.tsx` are pruned by refresh and backfilled by game fetches

### Problem

`backend/src/utils/Teams.tsx` is a hand-maintained list of teams known to the app but missing from
the database. It had no automation around it: teams that reached the database stayed in the file
forever (drift), and teams still missing could only be inserted by hand — refreshing the games never
fixed the team catalog.

### Solution

- **`TeamService` (`backend/src/teams/teams.service.ts`)**
  - `readPendingTeams()` / `writePendingTeams()` parse and rewrite `backend/src/utils/Teams.tsx` as a
    `{ uniqueId: label }` map.
  - `prunePendingTeamsFile()` removes every pending team already stored in the database. It runs at
    the end of `getTeams()`, so `POST /teams/refresh` shrinks the file to the teams that are really
    missing (verified: 1051 stale entries removed on the first run).
  - `addPendingTeamsOfLeague(league)` adds the pending teams of one league when the provider (ESPN)
    still returns them, **only after confirming the write landed** (`findOne()`); a team ESPN no
    longer returns or a failed write stays in the file. Matching is by **exact `uniqueId`** only —
    abbreviation matching could store a team under the wrong league (e.g. `NCAAB-BOS` built from a
    NCAAF team abbreviated `BOS`). PWHL teams are skipped (not served by ESPN).
- **`GameService._fetchUniqueGames()` (`backend/src/games/games.service.ts`)** — calls
  `addPendingTeamsOfLeague()` before fetching a league's games, so updating the matches is enough to
  backfill the team catalog.
- **`espnAllData.ts`** — new helpers `resolveESPNLeagueKeys(league)` (league → ESPN keys, `[]` for
  non-ESPN leagues) and `getESPNLeagueKeyForTeamId(uniqueId)` (uniqueId → ESPN key) select the
  pending entries a league's ESPN fetch can actually resolve.

ESPN only: no other team source was touched.

## Fixed: PWHL current-group records read the standings of the wrong season

### Problem

`getPWHLScores()` splits dates in two: past groups use the local schedule replay, the group covering
today keeps the old behaviour — records from the official standings feed. But the standings call
passed **no** `season_id`, so `getPWHLStandings()` fell back to `resolveCurrentRegularSeason()`,
which only knows regular seasons. During a pre-season (today: 2026-27 pre-season) that resolution
finds no regular season covering today and no ended one to keep — it returns the closest upcoming
regular season, whose standings feed answers for a season that has not started: **every
`homeTeamRecord` / `awayTeamRecord` of the current group came back empty**.

### Solution

- **`backend/src/utils/fetchData/hockeyData.ts`** — the current-group branch now passes the
  covering season's `season_id` to `getPWHLStandings()` explicitly (single covering season only;
  several overlapping seasons still fall back to the default resolution), so a current pre-season
  or playoff group reads its own standings.
- **Tests** (`hockeyData.spec.ts`): fixed three stale `mockFeed()` calls missing the `seasons`
  argument, and corrected the past-group expectation — a finished season shows its **final** tally
  on every game (like the ESPN leagues), not the `asOf` slice.

## Removed: `game.show`, `game.color`, `game.backgroundColor`, and `team.value`

### Problem

A follow-up audit of the game/team payloads found four more write-only fields:

- **`Game.show`** — written by the ESPN/NHL/PWHL fetchers as `homeTeam.abbrev === teamId` (the exact
  expression already stored in `selectedTeam`) and by the day-placeholder in `games.service.ts`, but
  never used in any query or response consumer (the frontend only read it from the deleted
  `Cards.tsx`).
- **`Game.color` / `Game.backgroundColor`** — copies of the team colors written by the fetchers and
  the day placeholder; no backend logic ever read them (the API enrichment already computes
  `homeTeamColor`/`awayTeamColor` from the team documents when needed).
- **`Team.value`** — always written as `value: uniqueId` by the fetchers, so it duplicated
  `uniqueId`; the fetchers read it back only to stamp `teamSelectedId`/game `uniqueId`, i.e. they
  could read `uniqueId` directly.

### Changes

- **`backend/src/games/schemas/game.schema.ts`**, **`create-game.dto.ts`**, **`update-game.dto.ts`**,
  **`backend/src/utils/interface/game.ts`** — removed `show`, `color`, `backgroundColor` from the
  schema, DTOs and `GameFormatted`.
- **`backend/src/games/games.service.ts`** — the day-placeholder game no longer sets `show`, `color`
  or `backgroundColor`.
- **`backend/src/teams/schemas/team.schema.ts`**, **`create-team.dto.ts`**, **`update-team.dto.ts`**,
  **`backend/src/utils/interface/team.ts`** — removed `value` from the schema, DTOs and `TeamType`.
- **`backend/src/utils/fetchData/espnAllData.ts`** — teams no longer expose `value`;
  `getTeamsSchedule()`/`getEachTeamSchedule()` now take a `teamUniqueId` parameter (renamed from
  `value`) used for `teamSelectedId`, the game `uniqueId`, records and logs; the fetcher no longer
  writes `show`/`color`/`backgroundColor` on games and no longer passes `color`/`backgroundColor`
  down the call chain.
- **`backend/src/utils/fetchData/hockeyData.ts`** — same treatment for `getNHLTeamschedule()` /
  `getPWHLTeamschedule()` (parameter renamed to `teamUniqueId`, `color`/`backgroundColor`
  parameters dropped, game literals no longer write the removed fields).
- **`backend/src/utils/interface/card.ts`** — deleted: its `PropsCards`/`PropsCard`/`TeamBodyProps`
  interfaces were the leftover backend counterpart of the deleted frontend `Cards.tsx` and had no
  importer (the live `CardsProps` used by `CardLarge` lives in `frontend/utils/types.tsx`).
- **`backend/src/utils/fetchData/espnAllData.spec.ts`** — fixture team no longer carries `value`.

**Impact:** none on behavior — `show` duplicated `selectedTeam`, `color`/`backgroundColor` had no
reader, and `value === uniqueId` for every team the fetchers produce (so `teamSelectedId` and game
`uniqueId` values are unchanged). Existing MongoDB documents keep their old keys; the fields simply
become invisible to Mongoose once the schema drops them. No migration required.

## Removed: unused fields `divisionName`, `conferenceName` (Team) and `venueTimezone`, `divisionName` (Game)

### Problem

An audit cross-referencing the Mongoose schemas against every real read in the codebase showed that
these fields were **write-only**: the fetch layer stored them but no consumer ever read them.

- `Team.divisionName` / `Team.conferenceName` — written by `espnAllData.ts` (parsed from ESPN
  `standingSummary`) and `hockeyData.ts` (from the NHL/PWHL standings APIs), never read anywhere.
- `Game.venueTimezone` — written by the ESPN/NHL/PWHL fetchers, never read by the backend or the
  frontend (the frontend `GameFormatted` declared it but no component used it).
- `Game.divisionName` — declared in the schema and DTOs but never even written by any fetcher.

### Changes

- **`backend/src/teams/schemas/team.schema.ts`**, **`create-team.dto.ts`**, **`update-team.dto.ts`** —
  removed `conferenceName` and `divisionName`.
- **`backend/src/games/schemas/game.schema.ts`**, **`create-game.dto.ts`**, **`update-game.dto.ts`** —
  removed `venueTimezone` and `divisionName`.
- **`backend/src/utils/interface/team.ts`** — removed both fields from `TeamType` (the `TeamNHL`
  interface, which mirrors the external NHL API payload, keeps its own `conferenceName`/`divisionName`).
- **`backend/src/utils/interface/game.ts`** — removed `venueTimezone?` from `GameFormatted`.
- **`backend/src/utils/fetchData/espnAllData.ts`** — `getDivision()` only ever mattered for the team
  record; it was renamed **`getTeamRecord()`** and simplified to return just `record` (the
  `standingSummary` parsing for conference/division was dropped). The fetchers no longer write the
  removed fields.
- **`backend/src/utils/fetchData/hockeyData.ts`** — no longer writes the removed fields (NHL, PWHL
  teams and schedules).
- **`backend/src/games/games.service.ts`** — placeholder game no longer sets `venueTimezone`.

**Impact:** none on behavior — no consumer existed. Existing MongoDB documents keep their old
values; the fields simply become invisible to Mongoose (not projected) once the schema drops them.
No migration required.

## Added: `game.dataChangedAt` — the instant the live data actually changed

### Problem

`updateDate` is rewritten by `syncGameWithScore()` on **every** live sync, whether or not anything
moved. It therefore answers "when did we last poll the provider", which is useless for the frontend
question "is this game actually still being reported?" — a provider stuck on `"02:00"` for twenty
minutes is indistinguishable from one refreshing normally. Without a real change timestamp, the app
cannot tell a finished game from a live one whose feed went silent, and a live-looking clock can hang
on the card indefinitely.

### Changes

- **`backend/src/games/schemas/game.schema.ts`** — new optional `dataChangedAt` prop: ISO-8601 string of
  when `gameClock` / `gamePeriod` / scores / `gameStatus` last **changed value**.
- **`backend/src/games/games.service.ts`** — `syncGameWithScore()` snapshots the previous clock, period,
  both scores and the previous status before overwriting them, still writes `updateDate` on every sync,
  and writes `dataChangedAt` only when one of those values differs. A document that has no
  `dataChangedAt` yet gets one on its first sync, so existing data backfills itself without a migration.
- **`backend/src/games/dto/create-game.dto.ts`** and **`update-game.dto.ts`** — `dataChangedAt?: string`.

**Consumers:** the frontend `isLiveFeedStale()` (`frontend/utils/date.ts`) compares this timestamp
against a 15-minute threshold to decide when the `"Finalisation"` label should replace a stale live
clock. `updateDate` keeps its existing meaning and existing consumers (stale-team purge, grace
periods) are untouched.

## Fixed: a truncated ESPN fetch froze an intermediate tally as the season record

### Problem

`applySeasonFinalRecords()` decides that a finished season is over, then copies each team's **most
complete** tally onto **every** game of that season. Nothing checked that the batch actually held the
whole season, so a **truncated** fetch (ESPN quota exhausted, pagination cut short, or a team fetch
that silently failed) silently produced a wrong result: the intermediate tally of whatever games were
retrieved was written on the entire season, and displayed as the season's final record.

The `_backfillSeasonRecords()` pass added for the oldies records inherited the same flaw — it would
have propagated those partial numbers onto the stored games.

### The invariant used

A team's tally on its last game of a season accounts for **every** game it played that season. So a
tally implying **more** games than were fetched for that team is proof the batch is incomplete. Games
are de-duplicated per team by game identity, so the two rows a match produces (one per
`teamSelectedId`) do not inflate the count.

### Changes

- **`backend/src/utils/fetchData/espnAllData.ts`**
  - new exported **`getSeasonFinals(games)`** returning `{ verified, truncated }`: `verified` maps a
    `teamId` to its tally only when that tally accounts for every game held for the team; `truncated`
    lists the teams whose tally was rejected as incomplete.
  - `applySeasonFinalRecords()` uses it: a rejected team keeps its own per-game cumulative value instead
    of being given a number that may not be the season's, and a
    `[ESPN] Season looks truncated for N team(s) (…)` warning is logged.
- **`backend/src/games/games.service.ts`**
  - `_backfillSeasonRecords()` restores **only verified** tallies, so a partial fetch can never freeze a
    wrong record on the stored games. Truncated teams are left for a later, complete run. This filter is
    **not** redundant with `applySeasonFinalRecords()`: that pass deliberately leaves a truncated team's
    games holding their own cumulative value, so rebuilding the tally without the filter would pick an
    arbitrary intermediate number. No extra truncation warning is logged — `applySeasonFinalRecords()`
    already reported it for the same batch.
- **Tests**: `getSeasonFinals` (complete tally verified, oversized tally rejected, a duplicated match
  not counted twice, most-complete tally kept); `applySeasonFinalRecords` leaves the per-game tally
  untouched on a truncated season.

### Note on the existing fixtures

Two `applySeasonFinalRecords` tests used unrealistic data (a `33-39-10` tally — 82 games — on a batch of
two games). Under the new invariant that is a truncated season, so the fixtures were corrected to
tallies consistent with the number of games held. The behaviour they cover is unchanged.

### Files changed

- `backend/src/utils/fetchData/espnAllData.ts`
- `backend/src/utils/fetchData/espnAllData.spec.ts`
- `backend/src/games/games.service.ts`
- `backend/docs/utils/fetchData/espnAllData.ts.md`, `backend/docs/games/games.service.ts.md`
- `backend/CHANGELOG_ARCHITECTURE.md` — this entry.

## Added: oldies runs now refresh the per-game records at the end of the season

### Problem

An oldies run (`getLeagueGames({ addMissingOnly: true })`) could leave a past game with an **empty**
`homeTeamRecord` / `awayTeamRecord` forever, even once the season had been fetched again:

- A game stored **before** the per-game records existed has no record. The `addMissingOnly`
  comparison skips a game as soon as the stored records **match** the fetched ones. When the freshly
  fetched season carries no `record` for that team (ESPN omits it on some seasons), _both sides are
  empty_ → the comparison says "identical" → the game is skipped and its record is never filled.
- Worse, `create()` protected the **scores** against being overwritten by `null`, but **not** the
  records. A game refreshed because its scores differed (`Object.assign(existingGame, gameDto)`)
  therefore had its correct stored records overwritten by the empty fetched ones.

### Changes

- **`backend/src/games/games.service.ts`**
  - new private **`_backfillSeasonRecords(league, fetchedGames)`**: runs at the end of every oldies
    pass. It reads the season tally per team from the fetched games (already normalized to the final
    value by `applySeasonFinalRecords()`) and writes it onto every **stored** game of that season
    whose record is still empty. Restricted to the `uniqueId`s of the current fetch, and it only ever
    writes an empty slot, so it can fill gaps but never destroy data. Errors are caught and logged.
  - the `[Oldies] <LEAGUE> (season <year>)` summary line now also reports `records backfilled <n>`.
  - `create()` now drops an incoming `homeTeamRecord` / `awayTeamRecord` that is empty
    (`''` / `null` / `undefined`) when a record is already stored — mirroring the existing score guard.
- **Tests** (`games.service.spec.ts`): records backfilled onto a stored game with empty records; a
  stored record is never overwritten by the sweep; `create()` keeps the stored record when the fetched
  one is empty but still applies a score change; `create()` still writes a record when one is fetched.

### Files changed

- `backend/src/games/games.service.ts`
- `backend/src/games/tests/games.service.spec.ts`
- `backend/docs/games/games.service.ts.md`
- `backend/CHANGELOG_ARCHITECTURE.md` — this entry.

## Fixed: `Cannot read properties of undefined (reading 'fetchGames')` on every refresh

### Problem

Production logs were full of this, for unrelated leagues (`NCAAMH-BRWN`, `NCAAWH-QUIN`,
`NWSL-CHI`, `OLYMPICS-HOCKEY-WOMEN-SUI`, …):

```
TypeError: Cannot read properties of undefined (reading 'fetchGames')
    at getEachTeamSchedule (espnAllData.ts:777:49)
    at <anonymous> (espnAllData.ts:675:38)
    at Array.map (<anonymous>)
    at async GameService.getLeagueGames (games.service.ts:583:27)
```

Two independent defects stacked up:

1. **`leaguesData[leagueName]` was read without a guard** (`const baseUrl =
leaguesData[leagueName].fetchGames…`). `leaguesData` is built from `leagueConfigs`, so it has
   **no entry** for the PWHL (its games come from `hockeyData.ts`) nor for any unrecognized name.
2. **`TeamService.findAll(leagues)` fell back to an _unfiltered_ re-fetch.** When the query for the
   requested league matched nothing, it called `getTeams()` with **no argument**, which returns the
   teams of **every** league. Those teams were then processed under the single requested
   `leagueName` — so an `NWSL` refresh ended up iterating `NCAAMH-BRWN` and building NWSL schedule
   URLs for a college hockey team. That is why the failing team names had no relation to the league
   being refreshed, and why the problem showed up on many leagues at once.

The `TypeError` was then swallowed by `getEachTeamSchedule()`'s `catch`, which returned
`undefined`; both callers (`[...allGames, ...games]` in the aggregate-league recursion, and
`allGames[leagueID] = …` in `getTeamsSchedule()`) require an array, so the failure surfaced a
second time as a `TypeError` on `Array.map` — hiding the real cause behind a noisy stack.

### Changes

- **`backend/src/utils/fetchData/espnAllData.ts`**
  - `getEachTeamSchedule()` now checks `leaguesData[leagueName]` right after the aggregate-league
    branch and returns `[]` with a `No ESPN schedule config for league "<X>" (team <Y>) — skipped.`
    log — mirroring the guard `getESPNScores()` already had.
  - the `catch` returns `[]` instead of `undefined`.
- **`backend/src/teams/teams.service.ts`**
  - `findAll(leagues)` re-fetches **only the requested league** (`getTeams(leagues[0])`) and filters
    the result back on `leagues`; the unfiltered `getTeams()` bootstrap is now reserved for the
    no-filter case.
- **Tests**: two regression tests in `espnAllData.spec.ts` asserting `getTeamsSchedule()` resolves
  with empty lists (never `undefined`) for a league with no ESPN config.

### Files changed

- `backend/src/utils/fetchData/espnAllData.ts`
- `backend/src/utils/fetchData/espnAllData.spec.ts`
- `backend/src/teams/teams.service.ts`
- `backend/docs/utils/fetchData/espnAllData.ts.md`, `backend/docs/teams/teams.service.ts.md`
- `backend/CHANGELOG_ARCHITECTURE.md` — this entry.

## Fixed: no record on any past PWHL game (season never requested)

### Problem

`getPWHLScores(date)` requested the HockeyTech schedule **without `season_id`**:

```ts
fetch(`${pwhlAPI}?feed=modulekit&view=schedule&key=…&client_code=pwhl`);
```

The feed then silently answers with its **default** season — measured live, `season_id=10`
(2026-27 Pre-Season, 12 games, all dated 2026-11-22 → 2026-11-30). Two consequences, one after the
other:

1. the requested past day is **absent from the payload**, so `filter(date_played === date)` returned
   an empty list;
2. `applyPWHLHistoricalRecords()` replayed 12 **unplayed, future** games, so `seasonOver` was `false`
   and `finals` empty — hence `homeTeamRecord`/`awayTeamRecord` always `''`.

So no PWHL game from a past date ever showed a record.

### Why the obvious fix is not enough

Resolving the year through `getPWHLSeasonIds(year)` — what `fetchGamesData()` does — returns **four**
seasons for 2025: `2024-25 Regular Season`, `2025 Playoffs`, `2025-26 Preseason` and
`2025-26 Regular Season`. Merging their schedules into one `allGames` feeds **four seasons** to the
record replay, totalling them into a single plausible-looking but wrong record. It would also flip
`seasonOver` back to `false` for 2026 (the 2026-27 season starts in December).

### Changes

- **`backend/src/utils/fetchData/hockeyData.ts`**
  - new `getPWHLSchedule(seasonId?)` helper (the schedule fetch, now season-explicit);
  - new `getPWHLSeasonsForDate(date)` returning **`gameSeason`** (the entry whose span covers the
    date — regular season first, then playoffs, then pre-season) and **`recordSeason`** (the regular
    season a W-L-OTL comes from: the one covering the date, or, on a playoff date, the most recent
    regular season that ended before it);
  - `getPWHLScores()` reads the day's games from `gameSeason` and replays the record from
    `recordSeason` — one request when both are the same season, two otherwise. When no season covers
    the date (or the seasons feed fails) it falls back to the default feed rather than losing the day.
  - `PWHLSeason` is now a named type instead of an inline shape.
- **`backend/src/utils/fetchData/hockeyData.spec.ts`** — 5 new tests: the regular season covering a
  past date is requested, a playoff day reads games from the playoffs feed but the tally from the
  regular season, a single request when the day already belongs to the record season, the fallback to
  the default feed, and an empty result for a day with no game.
- **`backend/docs/utils/fetchData/hockeyData.ts.md`** — season-resolution rules and the record replay
  rewritten.

### Side findings, not fixed here

- `applyPWHLHistoricalRecords()` carries a `game_type` guard meant to skip playoff games, but
  `game_type` is an **empty string in every feed**, so that guard never fires. The three tallies stay
  apart because each is replayed from its **own** `season_id` — the group selection does the
  filtering, not that guard. The comment and the documentation now say so.
- `selectedTeam` is set to `home === id` in all three fetchers (`espnAllData`, `hockeyData` ×2).
  Taken alone that reads like a bug — the flag is `false` when the queried team plays away — but since
  every match is stored **twice**, exactly one of the two documents has the home team as its
  `teamSelectedId`, so `filterGames({ selectedTeam: true })` is in practice a de-duplication filter
  that keeps one row per match. Changing it to "home **or** away" would make the flag true on both
  copies and return each match twice. Left untouched.

Verified live: `getPWHLScores('2025-02-15')` → `MTL 19-8-3` vs `NY 12-13-5` (regular season);
`getPWHLScores('2025-05-07')` → `TOR 1-2-1` vs `MIN 6-1-1` (playoffs, its own tally).

## Fixed: a match was counted twice in the form dots (double-stored documents)

### Problem

A finished match is stored **twice**: each upstream feed writes its own document for the team it was
asked about, so the two rows describe the same match but differ by `teamSelectedId` — and their
`uniqueId`s differ too, because that id is prefixed with the selected team (`NHL-ANA-401892433` vs
`NHL-VGK-401892433`). `findRecentFormGames` returned both copies, so a single result filled **two
dots** and pushed a real game out of the `limit`. Because the duplicates have to fit inside the
`before` window to be counted, the outcome depended on where that bound fell: the modals of two
consecutive games showed rows that did not match each other.

`removeDuplicatesAndOlds` never cleaned this up — it keys on `teamSelectedId + startTimeUTC`, which
differs between the two copies.

### Changes

- **`backend/src/games/games.service.ts`** — the rows are collapsed on
  `${homeTeamId}-${awayTeamId}-${startTimeUTC}`, the stable identity of a match (`uniqueId` cannot be
  used as that key). Since the twins would otherwise consume the budget, the query **over-fetches**
  `limit * FORM_DUPLICATE_OVERFETCH` rows and the `limit` is applied only after deduplication.
- **`backend/src/games/tests/games.service.spec.ts`** — new test asserting the two copies of a match
  collapse into a single result, plus one for the over-fetch; the limit-clamping tests now assert the
  over-fetched value (1 → 3, 20 → 60, default 5 → 15).

### Deliberately left out of scope

The duplicate documents are still in the database, and `removeDuplicatesAndOlds` still does not
remove them: it keys on `teamSelectedId` (which differs between the copies) and then deletes by
`uniqueId` (which would remove both copies at once). Re-keying that cleanup is a destructive change
on the whole collection and deserves its own change.

## Fixed: form dots stayed empty for upcoming games (score filter applied after `limit`)

### Problem

`findRecentFormGames` dropped games without both scores **after** the query, in JavaScript, while
`limit` was applied by the database. With no `before` bound — which is exactly what an upcoming
game sends — a team's most recent games by date are its _scheduled fixtures_: the `$or` query
returned the next 5 unplayed games, the JS filter removed all of them, and the row came back empty.
A past game escaped the bug only because its own `startTimeUTC` already excluded the future fixtures.

### Changes

- **`backend/src/games/games.service.ts`** — the played-only condition moved into the Mongo filter:
  `homeTeamScore: { $ne: null }` and `awayTeamScore: { $ne: null }` now sit alongside `isActive` and
  the `$or`, so the database only counts finished games when applying `limit`. The JS-side filter is
  kept as belt-and-braces for documents stored with an explicit `undefined`.
- **`backend/src/games/tests/games.service.spec.ts`** — the filter assertion now includes both score
  conditions, plus a regression test asserting they are part of the _query_ rather than a post-filter.

## Added: `GET /games/team/:teamId/form` for the game modal's form dots

### Problem

The frontend derived a team's last-5 results from `GET /games/team/:id/results`, which filters on
`teamSelectedId`. Games are deduplicated by `uniqueId`, and `teamSelectedId` is produced by whichever
upstream feed happened to create the document, so it is stored on only **one** side of a match: the
opponent's id never lands on it. The returned history was therefore incomplete for that side (dots
missing or empty), and the query matched on a field that is not a reliable team key.

### Changes

- **`backend/src/games/games.service.ts`** — new `findRecentFormGames(teamId, before?, limit = 5)`:
  - filters on `$or: [{ homeTeamId: teamId }, { awayTeamId: teamId }]` (plus `isActive: true`), sorted
    by `startTimeUTC` descending, capped at `limit`, projected to the fields the client needs;
  - `before` is applied only when it parses as a date, as a **strict** `startTimeUTC: { $lt: before }`
    bound — strict so the displayed game itself is never returned. With no `before`, the team's most
    recent games are returned.
  - `limit` is clamped to `[1, 20]`, defaulting to 5 when it is missing or non-numeric.
  - Games missing either score are dropped: only a game already played counts as a result. The status
    is returned untouched, so the client stays the single source of truth for what counts as finished
    and for the overtime rule.
- **`backend/src/games/games.controller.ts`** — new `GET /games/team/:teamSelectedId/form`, forwarding
  `before` and `limit`. Like every other read route of the controller (`/team/:id`,
  `/team/:id/results`, `/league/:league/results`, …) it is **public**: `ApiKeyGuard` is reserved for the
  write and maintenance routes, and the frontend never sends an `x-api-key` header. Guarding it made
  every modal open return **401**.
- **`backend/src/games/schemas/game.schema.ts`** — two compound indexes added:
  `{ isActive: 1, homeTeamId: 1, startTimeUTC: -1 }` and `{ isActive: 1, awayTeamId: 1, startTimeUTC: -1 }`.
  `homeTeamId` / `awayTeamId` are plain props with no index of their own, so the `$or` query was a
  **full collection scan** on every call — the sort and the `before` bound could only be applied in
  memory. The same scan affected the day views and the orphan-team cleanup
  (`findUsedTeamIds()`), which query the same two fields.

### Notes / limits

- Storing a pre-computed "recent form" on the game or team document was considered and **rejected**:
  the computation is negligible, and three existing jobs mutate past games retroactively —
  `purgeOldestMonth()` deletes the oldest month under disk pressure,
  `getOldiesGames({ addMissingOnly })` backfills historical games, and `fetchGamesScores()` fills null
  scores later — so any stored row would silently drift from the truth. The index removes the real
  cost (the collection scan) without that risk.

### Tests

`backend/src/games/tests/games.service.spec.ts` — new `findRecentFormGames` describe block (7 tests):
the `$or` filter on both team fields with `isActive`, the strict `$lt` bound, an unparsable `before`
producing no bound, score-less games dropped, and the `limit` clamping (default 5, `1`, `20`, and
non-numeric → 5). The suite was 109 tests green after the change. The `afterEach` calls
`jest.clearAllMocks()` **and** `mockReset()` + `mockReturnThis()`: the former does not reset
`mockImplementation`, so the `find` override written for this block leaked into the sibling suites.

---

## Fixed: a completed game was deleted as "unresolved" because of its `gameStatus`

### Problem

The backend logged, on every `fetchGamesScores()` cycle:

```
[fetchGamesScores] Removing unresolved game MLS-SEA-557514 (MLS) started more than 90 days ago without a final status...
```

…even though the match is finished and shows a score on ESPN (SEA 4-3 DAL, _final after extra time_,
19/10/2019 — `STATUS_FINAL_AET`, `state: post`, `completed: true`).

Two independent defects combined:

1. **The import wrote a status no terminal-state check recognized.** The `gameStatus` IIFE of
   `getEachTeamSchedule()` (the _scoreboard_ path used by MLS/NWSL/Olympics) compared ESPN status
   names by **equality** against `STATUS_FINAL`, `STATUS_FULL_TIME`, `STATUS_POSTPONED`,
   `STATUS_CANCELLED`. ESPN suffixes the final states with how the game ended
   (`STATUS_FINAL_AET`, `STATUS_FINAL_PEN`, `STATUS_FULL_TIME_2`, …), so every one of them fell
   through to the generic `STATUS_*` branch and was stored as `"FINAL AET"` — a value outside the
   `['FINISHED', 'FINAL', 'CANCELLED', 'POSTPONED']` exclusion list.
2. **The 90-day purge deleted anything carrying such a status**, with no regard for the score. Its
   purpose (cf. the "stale active PWHL game" entry below) is to drop _stuck_ games whose result can
   never be recovered — not real historical games whose result is known.

The score cycle could not save it either: `fetchGamesForLiveScoreUpdate()` bounds its scan to the
last `staleGameMaxAgeDays` (90), so a 2019 game is never re-scored, even though the source still
serves it. The result was silent data loss of a legitimately scored match.

### Changes

- **`backend/src/utils/fetchData/espnAllData.ts`** — the inline IIFE is replaced by a new exported,
  unit-tested **`resolveScheduleGameStatus(status)`** that maps an ESPN `STATUS_*` name by **family**
  rather than by equality: `FINAL*` / `FULL_TIME*` → `FINISHED`, `POSTPONED*` → `POSTPONED`,
  `CANCELLED*` / `CANCELED*` → `CANCELLED`, `DELAYED*` / `SUSPENDED*` / `INTERRUPTED*` → `DELAYED`
  (consistent with `GameService._resolveStatus()`), `IN_PROGRESS*` → `IN_PROGRESS`, any other
  `STATUS_*` → a readable value (`STATUS_HALFTIME` → `"HALFTIME"`), no status → `null`.
  Case insensitive.
- **`backend/src/utils/gameStatus.ts`** (new) — shared definition of a terminal status:
  `TERMINAL_GAME_STATUSES` (for Mongo `$nin` filters) and `isTerminalGameStatus(status)` (anchored,
  case-insensitive regex also accepting the suffixed/legacy variants `FINAL AET`, `FINAL PEN`,
  `FULL TIME`, `CANCELED`). Replaces the two duplicated hardcoded lists so the score cycle and the
  purge cannot drift apart.
- **`backend/src/games/games.service.ts`**:
  - `removeStaleUnresolvedGames()` now additionally requires `homeTeamScore: null` **and**
    `awayTeamScore: null` — a game that already has a score is a real historical game, never a stuck
    one — and re-checks each candidate with `isTerminalGameStatus()` in memory so a legacy record
    stored as `"final"` or `"FINAL AET"` is spared too. Skipped games are logged
    (`[fetchGamesScores] Skipped N old game(s) carrying a score or a decided status…`).
  - `fetchGamesForLiveScoreUpdate()` and the purge both use `TERMINAL_GAME_STATUSES` instead of an
    inline literal list.

Both layers are intentional: fixing the import stops new records from being written with a bogus
status, and hardening the purge protects the records already in the database (which keeps their
`"FINAL AET"` values until they are re-imported).

### Files

- `backend/src/utils/gameStatus.ts` (new) + `backend/src/utils/gameStatus.spec.ts` (new)
- `backend/src/utils/fetchData/espnAllData.ts` + `espnAllData.spec.ts`
- `backend/src/games/games.service.ts` + `backend/src/games/tests/games.service.spec.ts`
- `backend/docs/utils/gameStatus.ts.md` (new), `backend/docs/utils/fetchData/espnAllData.ts.md`,
  `backend/docs/games/games.service.ts.md`, `backend/docs/README.md`

### Known limitation (not addressed here)

A game older than 90 days is still never re-scored by `fetchGamesForLiveScoreUpdate()` (the lower
bound that fixed a heap-OOM restart loop). Records already stored with a non-normalized status are
therefore _kept_ rather than resolved; correcting them requires a bounded one-off backfill or a
recovery pass that calls `getESPNGameScore()` (which resolves any ESPN event id, including 2019
ones) before purging.

## Added: twice-daily team records refresh cron, restricted to in-season leagues

### Problem

`team.record` (wins / losses / ties / otLosses, the tally the frontend shows on games of
the **current** season) had no dedicated refresh. It was only updated as a side effect of
`fetchGamesScores()` — when a game flips to `FINISHED` — and of the daily league rotation,
which is throttled by `needRefresh()` (every 3 days in season, 7 days off-season) and only
runs inside a 4 AM-11 AM New York window. So the record could stay stale for days.

### Changes

- **`backend/src/games/games.service.ts`** — new `refreshCurrentSeasonRecords()`:
  - keeps only leagues where `isCurrentSeason()` **or** `isPlayoffsPeriod()` covers today,
    so off-season leagues are skipped before any third-party call (zero cost);
  - fetches each kept team's cumulative record through
    `_fetchUniqueGames(league, undefined, teamRecords, true)` — no game schedule is built, so no
    `Game` document is created, updated or deactivated;
  - writes them through `TeamService.updateRecords()` and returns `{ leagues, updatedTeams }`;
  - the same records-only path is used for every league, including PWHL; it tries each team's
    detail record and falls back to its schedule record when needed;
  - a league that throws is logged (`[Records] Could not refresh records for …`) and does not
    abort the remaining leagues.
- **`backend/src/cronJob/cronJob.service.ts`** — two daily crons sharing
  `runTeamRecordsRefresh(slot)`:
  - `refreshTeamRecordsMorning()` — `0 6 * * *` = **3:00 AM `America/Los_Angeles`**
    (6 AM New York in winter, 9 AM New York in DST). The U.S. coasts are 3 hours apart, so
    anchoring on LA is the literal "3 AM U.S."; anchoring on New York would land on 0 AM.
  - `refreshTeamRecordsAfternoon()` — `0 15 * * *` = **9 AM Pacific / 12 PM New York**
    (3 PM New York in DST), a midday safety net for a skipped or failed morning run.
  - Both skip while `isHeavyRefreshRunning` (league rotation / oldies) and never overlap
    themselves (`isRefreshingTeamRecords`, released in `finally`).
- **`backend/src/games/games.controller.ts`** — `POST /games/refresh/records` (API key) for a
  manual run.
- **Tests** — 5 in `games.service.spec.ts` (only in-season leagues, playoffs included, nothing
  in season → no call at all, one failing league does not stop the others, never persists a
  game) + 5 in `cronJob.service.spec.ts` (both slots, heavy-refresh guard, self-overlap guard,
  flag released on error).
- **Docs** — `backend/docs/cronJob/cronJob.service.ts.md` (schedule table + section),
  `backend/docs/games/games.service.ts.md`, `backend/docs/games/games.controller.ts.md`.

### Files changed

- `backend/src/games/games.service.ts`
- `backend/src/games/games.controller.ts`
- `backend/src/cronJob/cronJob.service.ts`
- `backend/src/utils/fetchData/hockeyData.ts`
- `backend/src/utils/fetchData/hockeyData.spec.ts` (new)
- `backend/src/games/tests/games.service.spec.ts`
- `backend/src/cronJob/tests/cronJob.service.spec.ts`
- `backend/docs/cronJob/cronJob.service.ts.md`
- `backend/docs/utils/fetchData/hockeyData.ts.md`
- `backend/docs/games/games.service.ts.md`
- `backend/docs/games/games.controller.ts.md`

---

## Changed: oldies runs now force the capacity check after every league × year step

### Problem

`getOldiesGames()` called `purgeOldestMonthIfNeeded()` **without** `force` after each
league × year step. `purgeOldestMonthIfNeeded()` refuses to run more than once per hour
(`CHECK_INTERVAL_MS`), so in a long recovery (leagues × 5 seasons, minutes per step) every
check after the first returned `{ action: 'none' }` without even measuring the disk. The purge
therefore only happened once per hour while the DB kept growing — exactly the scenario that
fills the cluster to 100%.

### Changes

- `backend/src/games/games.service.ts` — `getOldiesGames(yearStr?, leagueParam?, options?)`
  accepts `options.forceCapacityCheck` (default `true`) and forwards it to
  `purgeOldestMonthIfNeeded(force)`. With `force: true` the 1-hour guard is bypassed **and**
  the 60s `getDiskUsage()` cache is invalidated, so each step measures the real usage and can
  purge one month if usage is ≥ 95%. The call is wrapped in `try/catch` (an unavailable
  `dbStats` must not abort the recovery) and logs
  `[Oldies] Capacity purge after <LEAGUE> <year>: ...` when a month is actually purged.
- `backend/src/games/games.controller.ts` — `POST /games/refresh/oldies` accepts `?force=false`
  to opt back into the throttled (hourly) capacity check.
- `backend/src/games/tests/games.service.spec.ts` — 3 new tests: forced by default, not forced
  with `forceCapacityCheck: false`, and recovery continues when the capacity check throws.
- Docs: `backend/docs/games/games.service.ts.md`, `backend/docs/games/games.controller.ts.md`.

### Files changed

- `backend/src/games/games.service.ts`
- `backend/src/games/games.controller.ts`
- `backend/src/games/tests/games.service.spec.ts`
- `backend/docs/games/games.service.ts.md`
- `backend/docs/games/games.controller.ts.md`

---

## Added: per-game team records — final tally of a past season, most recent tally of the current one

### Goal

Opening a game of a **past season** must show the win/loss/draw tally of that season (option chosen:
the **final, end-of-season** tally, identical on every game of that season), while a game of the
**current season** must show the **most recent** tally. ESPN leagues only.

### Problem

- The team-schedule path of `getEachTeamSchedule()` (the one used by NHL, NBA, MLB, NFL, the 6
  college leagues …) returned **no** `homeTeamRecord` / `awayTeamRecord` at all, so past seasons had
  no record and `_enrichGameWithTeamData()` fell back to `team.record` — today's tally, which is
  wrong for an old season.
- The scoreboard/summary paths read `competitor.records.find(r => r.type === 'total')`, but the NHL
  scoreboard and the NHL season schedule only expose `type: 'ytd'` (and the season schedule puts the
  data under the singular `competitor.record`). Those lookups always returned `''` — a latent bug for
  every `ytd`-shaped league.
- `fetchGamesScores()` froze `game.homeTeamRecord` at the time the score was synced, which is the
  opposite of "most recent" for the current season.

### Solution

- **`backend/src/utils/fetchData/espnAllData.ts`**
  - New `extractCompetitorRecord(competitor)` — reads both ESPN shapes (`record` / `records`,
    `displayValue` / `summary`), picks `total` → `ytd` → first entry, strips the `", 109 PTS"`
    hockey suffix. Now used by the 3 former `records.find(… 'total' …)` sites **and** by the
    team-schedule mapping, which gained `homeTeamRecord` / `awayTeamRecord` (cumulative per game).
  - New `applySeasonFinalRecords(allGames)`, called at the end of `getTeamsSchedule()` so it sees the
    whole league batch (a single team's fetch does not contain its opponents' last game, hence the
    league-level pass):
    - every fetched game already started (season over) → each team's **final** tally, taken from its
      most complete record (max games played, so pre-season tallies lose), copied onto all its games;
    - any game still upcoming (season in progress) → records **cleared**, so readers fall back to
      `team.record`, always kept up to date by `syncGameWithScore()` → `updateRecord()`.
- **`backend/src/games/games.service.ts`**
  - The `addMissingOnly` (oldies) comparison now also checks `homeTeamRecord` / `awayTeamRecord`, and
    the `existingResults` projection fetches them. Games stored before this change are therefore
    **backfilled** on the next oldies run instead of being skipped forever, and the check converges
    (both sides equal afterwards).
  - `fetchGamesScores()` no longer writes the per-game record (see above).
- **PWHL is untouched** (`hockeyData.ts` was not modified), as requested.

### Files changed

- `backend/src/utils/fetchData/espnAllData.ts` — `extractCompetitorRecord()`, `recordGamesPlayed()`, `applySeasonFinalRecords()`, records on the team-schedule mapping, 3 unified lookups.
- `backend/src/games/games.service.ts` — records included in the oldies `existingResults` projection + `sameResult`, record freeze removed from `fetchGamesScores()`.
- `backend/src/utils/fetchData/espnAllData.spec.ts` (new) + `backend/src/games/tests/games.service.spec.ts` — unit tests.
- `backend/docs/utils/fetchData/espnAllData.ts.md`, `backend/docs/games/games.service.ts.md` — documentation.

### Result

- `npx jest` → 8/8 suites, 191/191 tests pass.
- Live checks against the real ESPN API:
  - NHL `season=2025`: 3012 games, 0 empty record, **0 team with more than one value**; `NHL-BOS 33-39-10`, `NHL-WSH 51-22-9` (the true 2024-25 final tallies).
  - NHL current season: 2646 games, all records cleared → `team.record` (most recent).
  - MLS `season=2025` (scoreboard path): 1088 games, 0 team with more than one value (the only 2 empty records are the MLS All-Star game, `MLS-MLS` vs `MLS-LMX`, which has no season tally).
  - MLS current season: 212/212 records cleared.
  - `getESPNScores('NHL', '2025-04-01')` now returns `"30-36-9"` instead of `''` (the `ytd` bug), same for `getESPNGameScore()`.

## Fix: capacity purge threshold set to 95% — tests and docs aligned

### Problem

`GameService.DISK_USAGE_THRESHOLD` was raised from `0.9` (90%) to `0.95` (95%), but the test
fixtures and the documentation still assumed 90%. Two tests in
`backend/src/games/tests/games.service.spec.ts` mocked `getDiskUsage()` at `0.95` — exactly _at_
the threshold, so `purgeOldestMonthIfNeeded()` returned `"none"` while the tests expected
`"purged"`:

- `purgeOldestMonthIfNeeded > should purge ONLY the oldest month when disk usage exceeds threshold`
- `purgeOldestMonthIfNeeded > never loops: purges a single month even when usage stays above threshold`

### Solution

- **Tests** (`games.service.spec.ts`): the "above threshold" fixtures now mock `0.97`
  (`usedMB: 97` / `totalMB: 100`), which stays strictly above the threshold; stale comments
  referencing "90%" were rewritten to reference the threshold generically or the new 95% value.
- **Tests** (`games.controller.spec.ts`): the mocked `getCapacityStatus()` payload now reports
  `threshold: 0.95` instead of the stale `0.9`.
- **Source** (`games.service.ts`): the JSDoc on `getCapacityStatus().threshold` no longer claims
  "default 0.9" — it points at `DISK_USAGE_THRESHOLD` (0.95).
- **Docs** updated from 90% to 95%: `backend/docs/games/games.service.ts.md`,
  `backend/docs/games/games.controller.ts.md`, `backend/docs/cronJob/cronJob.service.ts.md`.
- The `0.85` "CRITICAL" early-warning in `getDiskUsage()` is unchanged (still below the 95%
  trigger, so it keeps warning _before_ a purge).

### Result

- `npx jest` → 8/8 suites, 199/199 tests pass (the 2 previously failing purge tests are fixed).
- Note: the 2 failures listed as "pre-existing" in the _phantom playoff games_ entry below are
  exactly these tests; they are now resolved.

## Fix: phantom playoff games now deactivated immediately when their series is already decided

### Problem

When a playoff series ends early (e.g. Cubs swept 0-2 by Padres in the 2026 NLWC), ESPN **never
creates the event** for the remaining games. There is no status to detect: no `STATUS_CANCELLED`,
no `STATUS_POSTPONED`, nothing — the game is simply absent from the feed. Those games stayed
`isActive: true` and visible in the API for the full **48-hour grace period**
(`missingSince: 2026-10-01T16:53:58Z` → deactivation only on 2026-10-03), showing users a match
that could never be played.

The grace period was designed for the opposite case: _undecided_ "if necessary" playoff games
(Game 5/6/7) that transiently disappear from the source and reappear, where a flicker must be
avoided. A decided series is not transient — the game will never come back.

### Solution

- **`GameService.decidedSeriesPattern` + `GameService._isSeriesDecided(seriesStatus?)`**
  (`backend/src/games/games.service.ts`, new): matches ESPN `series.summary` strings certifying the
  series is over — `(?:win|wins|won)\s+(?:the\s+)?series`, `series (is) over`, `series won`
  (covers `"SD wins series 2-0"`, `"LAD wins the series 4-3"`, `"Series over"`).
- In `getLeagueGames()`, a future game absent from the fresh fetch is now deactivated **immediately**
  when `_isSeriesDecided(g.seriesStatus)`, bypassing the grace period entirely and never writing
  `missingSince`. It is grouped in a separate `toDeactivateDecided` list with its own log line so
  the two deactivation reasons stay distinguishable.
- The `existingFuture` projection now also selects `seriesStatus` (previously only
  `uniqueId` / `missingSince`).
- The check is placed **after** the "game is back in the source" test, so a reappearing game is
  always confirmed first and never deactivated despite a stale decided `seriesStatus`.
- An empty/absent `seriesStatus` returns `false`: absence of proof keeps the normal grace period,
  so no game is deactivated on a guess.

`seriesStatus` is reliably available on these future games because `syncGameWithScore()` already
propagates it to later games of the same matchup (games.service.ts) — which is exactly how the
phantom Game 3 carried `"SD wins series 2-0"`.

### Tests

- `backend/src/games/tests/games.service.spec.ts` — 4 new tests in
  `getLeagueGames playoff grace period`: immediate deactivation on a decided series (asserting no
  `missingSince` write), the same while mid-grace-period, grace period still applied for an
  undecided status (`"Series tied 1-1"`), and grace period still applied when `seriesStatus` is
  absent.
- 58 passed / 2 failed. The 2 failures are **pre-existing** and unrelated
  (`purgeOldestMonthIfNeeded` disk-usage threshold, expecting `"purged"` but receiving `"none"`);
  they fail identically on the unmodified baseline (verified via `git stash`).

### Files changed

- `backend/src/games/games.service.ts` — pattern + helper, projection, short-circuit, deactivation.
- `backend/src/games/tests/games.service.spec.ts` — 4 new tests.
- `backend/docs/games/games.service.ts.md` — documented the decided-series short-circuit.

## Chore: dead `purgeOldestMonth` test removed, stale cron doc fixed, purge log gaps closed

### Changes

- **Dead test removed** — `backend/src/cronJob/tests/cronJob.service.spec.ts`: deleted the
  `describe('purgeOldestMonth (twice-daily time-based purge)')` block (4 tests calling
  `CronService.purgeOldestMonth()`, a method that does not exist) plus its mock. At HEAD this
  block made the whole suite fail to compile (`TS2339` ×4), so `cronJob.service.spec.ts` could
  not run at all; the suite now runs (15 tests).
  - `backend/docs/cronJob/cronJob.service.ts.md` — removed the stale Key Feature line and the
    schedule-table row for the non-existent twice-daily `purgeOldestMonth()` cron (the code has
    8 crons, none of them a twice-daily purge; the oldest-month purge is the hourly
    `monitorDiskCapacity()`).
- **Log gaps closed** — `backend/src/games/games.service.ts` `purgeOldestMonthIfNeeded()` now
  logs `[Capacity Manager]` on the two previously silent outcomes (skipped by the 1-hour guard,
  and below the 90% threshold), so all four paths (`purged` / `skipped` / `below threshold` /
  `error`) are visible in the logs.

### Result

- `npx tsc --noEmit` → 0 errors.
- `npx jest --runInBand` → 7/7 suites, 175/175 tests pass. Note: with the default parallel
  workers, `utils.spec.ts › needRefresh (empty games)` can hit its 5s timeout — that test
  performs a real `fetch` to `site.api.espn.com` and 7 concurrent ts-jest workers can starve it;
  it passes in isolation and serially (environment-dependent flake, not a code defect).

---

## Changed: `POST /games/refresh/allOldies` — 30-second wait between purge retries

### Goal

After each league's `getOldiesGames()`, the endpoint retries `purgeOldestMonthIfNeeded()` up to 5 times.
Each attempt now waits **30 seconds** before the next one (except after the last), so MongoDB disk
usage has time to settle between deletions.

### Changes

- `backend/src/games/games.controller.ts` — `refreshAllOldies()`: fixed the dead retry loop
  (`for (i < 0; ...)` → `for (let i = 0; i < 5; i++)`), passes `force: true`, and awaits
  `setTimeout(30 * 1000)` between attempts (skipped after the 5th).
- `backend/src/games/games.service.ts` — `purgeOldestMonthIfNeeded(force = false)`: `force: true`
  bypasses the 1-hour `CHECK_INTERVAL_MS` guard (otherwise retries 2–5 would return `none` without
  purging) and invalidates the 60s `getDiskUsage()` cache so each retry re-measures real usage.
- Docs: `backend/docs/games/games.controller.ts.md` (endpoint now fully documented: random league
  order, per-league purge retries, 30s wait, `force` semantics), `backend/docs/games/games.service.ts.md`
  (`force` param), `backend/docs/cronJob/cronJob.service.ts.md` (fixed stale "every 6 hours" →
  hourly `0 */1 * * *`, matching the code).

---

## Added: `GET /games/league-day/:gameDate` — day games grouped by league (+ favorites section)

### Goal

The frontend day view uses this route for **past dates**, where leagues are more meaningful
than kick-off hours, and it must receive the grouping, the section order and the favorites
section already computed.

### Changes

- `backend/src/games/games.service.ts`
  - `_findEnrichedGamesForDay(gameDate, leagues?, maxResults?, skip?)` (private) — the read-only
    query/enrichment shared by the day views, extracted from `findByDateHour` with identical
    behaviour (active + `homeTeamId === teamSelectedId`, `leagues` filter, today's 3-hour
    yesterday window, `skip`/`limit`, `startTimeUTC` sort, 12-hour `FINISHED` guard,
    `_enrichGameWithTeamData`). Empty day → `[]`.
  - `findByDateLeague(gameDate, leagues?, maxResults?, skip?, favoriteTeams?)` — groups the
    enriched games by league and returns
    `{ groups: [{ key: 'FAVORITES'?, games }, { key: <league>, games }, …] }`:
    - the leading `FAVORITES` group is built from the `favoriteTeams` param
      (`,` / space / `+` separated team `uniqueId`s) and only added when at least one favorite
      team plays that day; the same games **stay** in their league group;
    - league groups are ordered alphabetically (`localeCompare`; unknown/empty league → `OTHER`,
      sorted like any other league name);
    - games are ordered from oldest to most recent (`startTimeUTC` ascending) inside every group.
      Empty day → `{ groups: [] }` (still no
      refresh-on-empty).
  - `findByDateHour` now delegates to `_findEnrichedGamesForDay` (returns `{}` on an empty day).
- `backend/src/games/games.controller.ts` — new `GET /games/league-day/:gameDate` with `leagues`,
  `maxResults`, `skip` and `favoriteTeams` query params (no conflict with `GET /games/league/:league`).
- `backend/src/games/tests/games.service.spec.ts` — added `skip`/`limit` to the model mock and a
  `findByDateLeague` suite (alphabetical league order, games oldest-to-newest within each group,
  favorites on the away team, favorites omitted, leagues filter + pagination, empty day without
  `getAllGames`).
- `backend/src/games/tests/games.controller.spec.ts` — `findByDateLeague` mock + forwarding tests.

### Docs

- `backend/docs/games/games.service.ts.md` — documented `_findEnrichedGamesForDay` and
  `findByDateLeague` (payload, ordering, favorites duplication).
- `backend/docs/games/games.controller.ts.md` — added the new route.

---

## Fixed: capacity purge wiped the whole database — now deletes only the oldest month

### Problem

`POST /games/capacity/check` (and the 6-hourly `monitorDiskCapacity()` cron) called
`GameService.purgeOldestYearsIfNeeded()`, which deleted **entire years** in a `for` loop (oldest first) and,
after each deletion, re-checked disk usage to decide when to stop (`break` once < 90%).

But `getDiskUsage()` serves a value cached for 60 seconds (`DISK_USAGE_CACHE_TTL_MS`), and that cache had just
been filled by the very check that triggered the purge. Every post-deletion re-check therefore returned the
same stale "≥ 90%" figure, the `break` never fired, and the loop kept deleting year after year until **the
whole database was emptied**.

### Solution

When usage ≥ 90%, the purge now performs a **single call to `purgeOldestMonth()`** (deletes only the oldest
month, e.g. `2016-09`) and returns immediately. **No loop at all** — a stale cache can never trigger repeated
deletions. Space is freed progressively: each subsequent check (cron every 6h / manual endpoint) may purge one
more month.

- Renamed `purgeOldestYearsIfNeeded()` → **`purgeOldestMonthIfNeeded()`**.
- Return shape changed: `{ action, diskUsage, purgedYear?, purgedMonth?, deletedCount?, remainingYears? }`
  (replaces `purgedYears?: number[]`).
- `diskUsage` in the response is the measurement that _triggered_ the purge (taken before the deletion); it is
  re-measured on the next check once the 60-second cache expires.
- Removed the now-unused private helper `deleteGamesForYear()`.

### Files changed

- `backend/src/games/games.service.ts` — new `purgeOldestMonthIfNeeded()`, removed `deleteGamesForYear()`, oldies
  capacity-check call updated.
- `backend/src/games/games.controller.ts` — `POST /games/capacity/check` delegates to the new method (also fixed
  decorator indentation).
- `backend/src/cronJob/cronJob.service.ts` — `monitorDiskCapacity()` delegates to the new method and logs the
  purged month instead of purged years.
- `backend/src/games/tests/games.service.spec.ts` — tests updated + regression test asserting the purge is
  triggered **exactly once** even when usage stays above the threshold.
- Docs: `backend/docs/games/games.service.ts.md`, `backend/docs/games/games.controller.ts.md`,
  `backend/docs/cronJob/cronJob.service.ts.md`.

---

## Added: summary counter logs after purging unresolved / missing-score games

### Changes

- `backend/src/games/games.service.ts`:
  - In `removeStaleUnresolvedGames()`: added a summary log `[fetchGamesScores] Removed ${deletedCount} unresolved game(s) started more than ${maxAgeDays} days ago.` after completing the deletion loop.
  - In `removeOldGamesWithoutScore()`: added a summary log `[fetchGamesScores] Removed ${deletedCount} game(s) without score started more than 72h ago.` after completing the deletion loop.
- `backend/src/games/tests/games.service.spec.ts`: updated tests to assert the summary log after deletions.

---

## Changed: `getOldGames` cron selects a random year strictly between `currentYear - 1` and `currentYear - maxYearBeforeDelete`

### Purpose

In `CronService.getOldGames()` (runs daily at 10:00 AM), the random year selection previously included `currentYear` (`minYear + Math.floor(Math.random() * (currentYear - minYear + 1))`). Because the current/in-progress season was flagged as `isCurrentSeason: true`, it bypassed the `status.complete` dry-run check and was always unconditionally refreshed, even though in-progress seasons are already kept up-to-date by the regular rotation (`refreshLeaguesOneByOne`) and live score crons.

### Changes

- `backend/src/cronJob/cronJob.service.ts`: the random year range is now bounded by `maxOldieYear = currentYear - 1` instead of `currentYear`. The cron strictly picks a random league from `League` and a random past year in `[currentYear - maxYearBeforeDelete .. currentYear - 1]`.
- All selected years are past seasons, allowing the `status.complete` optimization to skip DB writes whenever a past season is already fully retrieved.
- `backend/src/cronJob/tests/cronJob.service.spec.ts`: updated the unit test to verify that `randomYear` is strictly within `minYear .. currentYear - 1` and never hits `currentYear`.

---

## Added: weekly purge of stale teams without active games

### Purpose

Delete teams that disappeared from the provider (renamed/defunct) and have no
active game left: candidates are teams whose `updateDate` is older than 2
months (refreshed monthly by `getTeams()`) and that are referenced by **no**
`isActive: true` game (`teamSelectedId`/`homeTeamId`/`awayTeamId`).
`HistoricalTeams` entries and `isActive === false` teams are never deleted
(display fallback for oldies). A team still referenced by any active game is
kept (covers off-season leagues).

### Files

- `backend/src/teams/teams.service.ts` — `findStaleTeamCandidates()`,
  `purgeStaleTeamsWithoutGames(usedTeamIds)`
- `backend/src/games/games.service.ts` — `findUsedTeamIds()`,
  `purgeStaleTeamsWithoutGames()` (delegates to TeamService, no circular
  dependency)
- `backend/src/cronJob/cronJob.service.ts` — `purgeStaleTeams()` weekly Sunday
  4AM UTC (refreshes teams first, then purges)
- `backend/src/games/games.controller.ts` — `POST /games/teams/purge-stale`
  (API key)
- `backend/src/teams/tests/teams.service.spec.ts`,
  `backend/src/games/tests/games.service.spec.ts`,
  `backend/src/cronJob/tests/cronJob.service.spec.ts` — new tests
- `backend/docs/teams/teams.service.ts.md`, `backend/docs/games/games.service.ts.md`,
  `backend/docs/cronJob/cronJob.service.ts.md` — documentation

### Verification

`tsc --noEmit` clean; Jest suites pass.

---

## Change: Team catalogs and color maintenance

Expanded static catalogs and synchronized frontend/backend colors while preserving provider identifiers and avoiding duplicate aliases. College additions use lighter text and darker backgrounds; contrast requires separate validation. Redundant color properties were removed without changing effective values.

Documentation now describes general architecture and maintenance rather than team-specific decisions or color provenance. Catalog metadata does not import teams or schedules; database-driven regeneration can replace manual team entries and update colors.

## Change: Degenerate color pairs (color === background) treated as unknown

Entries where `color` equals `backgroundColor` (e.g. `#000000`/`#000000`, or the `#NULL` artifact) are unusable for display. New `isDegenerateTeamColors()` in `Colors.ts` makes such pairs "unknown" everywhere: `getTeamColors()` never returns one (cross-college fallback then `DEFAULT_TEAM_COLORS`), `_resolveTeamColors()` in `games.service.ts` no longer trusts them, and the ESPN team mapping (`espnAllData.ts`) replaces a `color === alternateColor` pair with the resolved fallback colors. General validation guidance is maintained in `COLORS_REPORT.md`.

### Files

- `backend/src/utils/Colors.ts` — `isDegenerateTeamColors()` + degenerate-aware `getTeamColors()`
- `backend/src/utils/fetchData/espnAllData.ts` — degenerate pair guard at fetch time
- `backend/src/games/games.service.ts` — `_resolveTeamColors()` degenerate-aware
- `backend/src/utils/Colors.spec.ts` + `backend/src/games/tests/games.service.spec.ts` — new tests
- `COLORS_REPORT.md` — general color validation checklist

## Change: University teams borrow colors from another college league when missing

Some university teams come back from ESPN without colors; their `ColorsTeam` entry was then stored as the generic placeholder (`#ffffff` on `#000000`) and the UI showed a white-on-black card. `backend/src/utils/Colors.ts` now exposes `getTeamColors(uniqueId)`: a known, non-placeholder entry is returned as-is; for a **university league** with a missing/placeholder entry the same university abbreviation is looked up in the other college leagues (a school keeps the same colors across sports, e.g. `NCAAB-X` → `NCAAF-X`); every other case (non-college leagues included) keeps `Colors.default`. This applies at fetch time (ESPN + NHL/PWHL team mapping) and at display time via the new `GameService._resolveTeamColors()`, so already-stored teams show the borrowed colors without waiting for a re-fetch.

### Files

- `backend/src/utils/Colors.ts` — `DEFAULT_TEAM_COLORS`, `isDefaultTeamColors()`, `COLLEGE_LEAGUES`, `getTeamColors()`
- `backend/src/utils/fetchData/espnAllData.ts` — fallback branch uses `getTeamColors(uniqueId)`
- `backend/src/utils/fetchData/hockeyData.ts` — NHL/PWHL team mapping uses `getTeamColors(uniqueId)`
- `backend/src/games/games.service.ts` — new `_resolveTeamColors()` used by `_enrichGameWithTeamData()`
- `backend/src/utils/Colors.spec.ts` + `backend/src/games/tests/games.service.spec.ts` — unit tests
- `backend/docs/utils/Colors.ts.md` (new) + `espnAllData.ts.md`, `hockeyData.ts.md`, `games/games.service.ts.md` — documentation

## Change: NCAA team discovery via scoreboard pages + league-scoped university logos

`getESPNTeams()` keeps the classic `GET teams` list, then enriches `CollegeLeague` teams add-only by scanning up to 10 scoreboard pages (`limit=1000`, early stop) of the current year; teams without `isActive` (partial scoreboard objects) are accepted. New `resolveUniversityLogo(league, abbrev)` tries `'{LEAGUE}-{ABBREV}'` first with systematic fallback to `'{ABBREV}'` (used in team mapping, match payloads, `getTeamsLogo()`, pre-save fallback). Missing logo links are backfilled with AND without the league prefix by `backfillMissingUniversityLogos()`, which runs ONLY at the end of `getTeams()` (manual `POST /teams/refresh` or monthly `updateTeams` cron — never on game fetches). Colors already keyed per league via `uniqueId` — unchanged.

### Files

- `backend/src/utils/fetchData/espnAllData.ts` — 10-page scoreboard enrichment + `resolveUniversityLogo()` + match logo fallbacks
- `backend/src/teams/teams.service.ts` — pre-save resolver + `backfillMissingUniversityLogos()` at end of `getTeams()` only
- `backend/src/games/games.service.ts` — `getTeamsLogo()` + `_enrichGameWithTeamData()` use the resolver
- `backend/docs/utils/fetchData/espnAllData.ts.md` + `backend/docs/teams/teams.service.ts.md` — documented discovery + logo resolution/backfill

## Change: NCAA oldies back to team-schedule endpoint (Olympics/soccer unchanged)

College leagues (`NCAAF, NCAAB, NCCABB, WNCAAB, NCAAMH, NCAAWH`) fetch history via the team schedule endpoint again (`teams/{id}/schedule?seasontype=&season=`): the `scoreboard?dates={year}` path (introduced in `e2e60ed`) does not return their full history. Olympics + soccer (`MLS`/`NWSL`) keep the scoreboard path, including oldies via explicit `season`. `NCAAS` is intentionally not restored.

### Files

- `backend/src/utils/fetchData/espnAllData.ts` — removed `collegeLeagues` from the scoreboard branch (back to `else`/team-schedule path)
- `backend/docs/utils/fetchData/espnAllData.ts.md` — created, documents both fetch paths

## Change: `getOldiesGames` skips the current year by default (explicit `?year=` still forces it)

Without a `year` param, `getOldiesGames()` now loops from `currentYear - 1` down to the oldest allowed year instead of starting at `currentYear`. The current (in-progress) season is already covered by the normal refresh (`getLeagueGames` / rotation cron), so fetching it again via oldies was duplicate work. Forcing remains possible via `POST /games/refresh/oldies?year=<currentYear>&league=<LEAGUE>` — the explicit-year validation (`minYear..currentYear`) is unchanged.

### Files

- `backend/src/games/games.service.ts` — default loop starts at `currentYear - 1`
- `backend/src/games/tests/games.service.spec.ts` — updated default-loop test, added explicit-current-year test
- `backend/docs/games/games.service.ts.md` — documented the default exclusion + explicit force

## Change: Oldies progress logging (`getOldiesGames`)

`getOldiesGames()` now logs `[Oldies] progress: <pct>% (<done>/<total>) — last: <LEAGUE> <year>` after each league×year step (in a `finally`, so failures still advance the counter), mirroring the existing `[getAllGames] progress` pattern. Useful to track long historical recoveries.

The per-game insertion loop in `getLeagueGames()` (oldies path only, `addMissingOnly: true`) also logs `[Oldies] <LEAGUE> (season <year>): insert progress: <pct>% (<processed>/<total>) — added <n>` at every 20% milestone plus a final 100% line, so the DB insertion phase itself shows advancement even when most games are skipped as already existing.

### Files

- `backend/src/games/games.service.ts` — progress counter in `getOldiesGames()` + insert-progress milestones in `getLeagueGames()`
- `backend/docs/games/games.service.ts.md` — documented the progress logging

## Change: Interrupted games keep a visible translated status (`DELAYED`); postponement behavior unchanged

### Problem

A temporarily interrupted game (e.g. a baseball rain delay / suspension) was being conflated with a true postponement: `_resolveStatus()` mapped `DELAY`/`RAIN`/`WEATHER` keywords to `POSTPONED`, and `syncGameWithScore()` then set `isActive = false`. The game disappeared from the responses and the frontend could never show it or translate its status.

### Solution

- `_resolveStatus()` now detects temporarily interrupted games (`STATUS_DELAYED` / `STATUS_SUSPENDED`, or `DELAY`/`SUSPENDED`/`INTERRUPTED`/`RAIN`/`WEATHER` text) and returns a distinct **`DELAYED`** status. A true postponement (`POSTPONED`/`POSTPONE`/`TBD`) or cancellation (`CANCELLED`) is still detected first, so a detail like "Postponed - Heavy Rain" stays a postponement.
- Because `DELAYED` is not in the `postponed`/`cancelled` conditions, `syncGameWithScore()` leaves the game `isActive = true` → it stays visible in API responses with `gameStatus = 'DELAYED'`.
- Postponed/cancelled games keep their existing behavior (unchanged).

### Files

- `backend/src/games/games.service.ts` — `_resolveStatus()` now returns `DELAYED` for interrupted games
- `backend/docs/games/games.service.ts.md` — documented the `DELAYED` status

## Fix: Stop `[fixScoreIssue]` log spam from future games with scores

### Problem

The `fixScoreIssue()` log (`Removing score for game X that has scores but hasn't started yet...`) appeared hundreds of times. Games like `NCAAWH-*`, `MLS-*` were repeatedly found with scores despite not having started.

### Root Cause

In `getLeagueGames()`, the ESPN/PWHL APIs return scores for games that haven't started yet. The `addMissingOnly` (oldies) flow already rejected future games entirely, but the **normal import flow** had no such guard — it called `create(game)` with the pre-game scores intact. This created an endless cycle:

1. `getLeagueGames` imports a future game with scores → scores written to DB
2. `fetchGamesScores()` → `fixScoreIssue()` finds it, logs a line, removes scores
3. Next `getLeagueGames` cycle re-imports the same scores → back to step 1

### Solution

Added a guard in `getLeagueGames()` that nullifies `homeTeamScore` and `awayTeamScore` for any game whose `startTimeUTC` is in the future, right before `create(game)` is called. This prevents pre-game scores from ever being persisted, eliminating the cycle.

### Files

- `backend/src/games/games.service.ts` — added score-stripping guard before `create(game)` in the import loop
- `backend/docs/games/games.service.ts.md` — documented the guard

## Change: League rotation now refreshes off-season leagues weekly instead of skipping them

### Problem

The `refreshLeaguesOneByOne()` cron skipped off-season leagues entirely (`isCurrentSeason` check). This meant that if a league released its schedule during the off-season (e.g. NFL in May, NBA/NHL in August), the system wouldn't pick it up until the season officially started.

### Solution

Replaced the hard off-season skip with a `needRefresh()` check that uses `numberOfDaysToRefresh()`:

- **Playoffs**: refresh every day
- **Regular season**: refresh every 3 days
- **Off-season**: refresh every 7 days

This ensures off-season leagues are still checked weekly for newly released schedules, while in-season leagues get refreshed more frequently.

### Files

- `backend/src/cronJob/cronJob.service.ts` — replaced `isCurrentSeason` skip with `needRefresh()` check in `refreshLeaguesOneByOne()`
- `backend/docs/cronJob/cronJob.service.ts.md` — updated documentation

## Changed: Unified fetch behavior - current season vs historical (`espnAllData.ts`, `utils.ts`)

### Problem

Different leagues had different fetch behaviors for normal refreshes, causing confusion and inefficiency. Historical data was being fetched on every normal refresh for some leagues. Also, the concept of "current year" didn't account for seasons spanning two calendar years (e.g., NHL Oct-Apr).

### Solution

Unified the year selection logic for **all leagues**:

- **Normal fetch** (no `season` param): Fetches only the **current season years** based on `startSeason`/`endSeason` config
- **Fetch oldest (`getOldiesGames`)**: Fetches historical years via the `season` parameter (up to 10 years back)

Added new utility function `getCurrentSeasonYears(leagueName)` in `utils.ts`:

- For seasons spanning two years (e.g., NHL Oct-Apr): returns both years (e.g., [2025, 2026] or [2026, 2027])
- For single-year seasons (e.g., MLB Mar-Sep): returns only the current year

This applies to:

- Games fetching in `getEachTeamSchedule()` for NCAA and Olympics (scoreboard API)
- Teams fetching fallback in `getESPNTeams()` for NCAA and Olympics

### Files changed

- `backend/src/utils/utils.ts` — Added `getCurrentSeasonYears()` function.
- `backend/src/utils/fetchData/espnAllData.ts` — Uses `getCurrentSeasonYears()` for normal fetch.
- `backend/CHANGELOG_ARCHITECTURE.md` — this entry.

---

## Fixed: NCAA college leagues games not fetching (`espnAllData.ts`)

### Problem

The NCAA college leagues were using the ESPN `/teams/${id}/schedule` endpoint with `seasontype` parameter to fetch games. However, ESPN does not populate this route for some college sports - it returns empty arrays or 404 errors.

This caused:

- No past games being retrieved for NCAA leagues
- No future games being retrieved for NCAA leagues
- Missing schedule data for these leagues

### Solution

Added all NCAA college leagues to the `collegeLeagues` set that uses the **scoreboard API** instead of the schedule API. The scoreboard API (`/scoreboard?dates=${year}`) returns all games for a year, which are then filtered by team ID.

The college leagues now using the scoreboard API:

- NCAAF (College Football)
- NCAAB (Men's College Basketball)
- NCCABB (College Baseball)
- WNCAAB (Women's College Basketball)
- NCAAMH (Men's College Hockey)
- NCAAWH (Women's College Hockey)

### Files changed

- `backend/src/utils/fetchData/espnAllData.ts` — Added `collegeLeagues` set and modified `getEachTeamSchedule()` to use scoreboard API for all college leagues.
- `backend/CHANGELOG_ARCHITECTURE.md` — this entry.

---

## Refactored: `getDiskUsage()` production hardening (`games.service.ts`)

The `getDiskUsage()` method was refactored for production robustness with the following improvements:

- **Type safety**: Replaced `(this.gameModel.collection as any).conn.db as any` with proper Mongoose API access via `this.gameModel.db.db` — eliminates hidden `any` casts and prevents runtime crashes if Mongoose internals change.
- **In-memory caching**: Added a 60-second TTL cache (`DISK_USAGE_CACHE_TTL_MS`) to avoid spamming `dbStats` on every call — critical when healthchecks or Kubernetes probes hit the endpoint frequently.
- **Accurate size calculation**: Now prioritizes `totalSize` (data + indexes across all collections) for shared clusters (M0/M2/M5), and falls back to `storageSize + indexSize` for dedicated clusters (M10+).
- **Percentage capping**: The percentage is now clamped to a maximum of 1.0 (100%) using `Math.min(rawPercentage, 1)`.
- **Critical threshold alerting**: Logs a `console.warn` when disk usage exceeds 85%, providing early warning before the 90% purge threshold.
- **Graceful degradation**: On transient errors, returns the last cached value instead of a cold fallback, ensuring continuity of service.

### Files changed

- `backend/src/games/games.service.ts` — `getDiskUsage()` refactored with caching, type safety, and production hardening.
- `backend/CHANGELOG_ARCHITECTURE.md` — this entry.

---

## Changed: `purgeOldestMonth` now runs twice daily (`cronJob.service.ts`)

The oldest-month purge cron was upgraded from **once daily (3AM UTC)** to **twice daily (3AM & 3PM UTC)** to accelerate time-based cleanup of historical game data.

- **Schedule**: `0 3,15 * * *` (3AM and 3PM UTC) — roughly 12 hours apart.
- **Behavior unchanged**: deletes all games from the oldest month in the DB (e.g. September 2016), logs the count and remaining years.
- **Tests updated**: `cronJob.service.spec.ts` describe block renamed to `purgeOldestMonth (twice-daily time-based purge)`.

### Files changed

- `backend/src/cronJob/cronJob.service.ts` — cron expression `0 3 * * *` → `0 3,15 * * *`.
- `backend/src/cronJob/tests/cronJob.service.spec.ts` — renamed describe block.
- `backend/docs/cronJob/cronJob.service.ts.md` — documented new schedule.

---

## Changed: Single league rotation cron (`cronJob.service.ts`)

The six fixed daily per-league crons (`updateMLBGames` 2 AM → `updateWNBAGames` 7 AM)
are replaced by ONE 10-minute cron, `refreshLeaguesOneByOne()`:

- **One league per 10-minute tick**, walking the whole `League` enum in order —
  covers every league daily (college/NWSL/Olympics included, which the fixed crons
  never refreshed), and bounds each third-party cycle to a single league.
- **Window 4 AM-11 AM New York** (`America/New_York`) — ticks outside the window
  are no-ops; 17 leagues × 10 min = the full list completes ~2 h50 after opening
  (~6 h50 AM NY), well inside the window. The cursor resets when the 4 AM window
  of a new NY calendar day opens (day key from the NY-converted clock).
- **Season-gated**: `isCurrentSeason` / `isPlayoffsPeriod` (10-day cached dates)
  skip off-season leagues without any third-party fetch; the slot is still consumed.
- **Slot consumed before awaiting**: a slow refresh never double-runs the same
  league; a restart resets the cursor and re-walks fresh leagues (skipped by the
  1-hour timestamp / staleness gates in `getLeagueGames`).
- **No overlap with the fast crons**:
  - schedules are offset — rotation `*/10` (:00,:10,…), scores `2-59/10`
    (:02,:12,…), availability `7-59/12` (:07,:19,…): no shared fire minute;
  - `GameService.isScoreRecoveryRunning` (new getter) lets the rotation postpone
    its tick while a score recovery cycle runs (slot not consumed, retried next tick);
  - conversely `CronService.isHeavyRefreshRunning` (rotation OR oldies) makes the
    scores and availability crons skip their tick.

### Files changed

- `backend/src/cronJob/cronJob.service.ts` — `refreshLeaguesOneByOne()` + removed `update{MLB,NBA,NFL,NHL,PWHL,WNBA}Games`; offset schedules + `isHeavyRefreshRunning` guards.
- `backend/src/games/games.service.ts` — `isScoreRecoveryRunning` getter.
- `backend/src/cronJob/tests/cronJob.service.spec.ts` — rotation tests (window, order, season skip, next-day idle, overlap postponement, fast-cron skip).
- `backend/docs/cronJob/cronJob.service.ts.md` — updated job table.

---

## Added: Season-gated recovery games fetch at startup (`cronJob.service.ts`)

Since the read-only routes change (`findAll` / `findByDate` / `findByDateHour` no longer
refresh on empty), a **cold or stale DB** would stay empty until the next daily/monthly
cron (up to ~24 h) — e.g. a deploy/restart in the evening, or a wiped games volume.

`CronService.onModuleInit` now schedules (2 min after boot, after the existing 30 s
score recovery) a one-shot `getAllGames(false, new Date())`:

- **Season-gated per league**: the `date` boundary makes `getAllGames` skip leagues
  where `isCurrentSeason(league, today)` / `isPlayoffsPeriod(league, today)` are false —
  off-season leagues are never fetched.
- **Warm restarts stay cheap**: `getLeagueGames`'s internal 1-hour timestamp freshness
  and `needRefresh` staleness gates skip already-fresh leagues; each attempt stamps the
  league (`'auto'` timestamp) so a crash/restart loop makes progress instead of
  re-fetching completed leagues.
- **Fresh-deploy gap closed**: `getAllGames` fetches teams first when the teams
  collection is empty — `checkLeagueGamesAvailability` cannot (its 30 % threshold
  compares against a zero team count, so it never triggers).

Why not piggyback on `fetchGamesScores`: it only updates scores of games **already in
the DB** (`fetchGamesForLiveScoreUpdate(2)`) and never inserts new scheduled games.
`checkLeagueGamesAvailability` does insert schedules but is window-limited (0–11 LA)
and has the zero-team edge above.

### Files changed

- `backend/src/cronJob/cronJob.service.ts` — recovery `getAllGames(false, new Date())` scheduled in `onModuleInit`.
- `backend/src/cronJob/tests/cronJob.service.spec.ts` — fake-timer test for the scheduled recovery.
- `backend/docs/cronJob/cronJob.service.ts.md` — documented the startup recovery job.

---

## Changed: Read-only game routes — no refresh-on-empty (`games.service.ts`)

The date-view routes (`GET /games/hour/:gameDate` → `findByDateHour`,
`GET /games/date/:gameDate` → `findByDate`, `GET /games` → `findAll`) no longer
trigger league refreshes:

- **Empty result** → returns `{}` / `[]` immediately. Previously, on a totally empty
  DB these paths awaited `getAllGames(false, gameDate, ...)` — and `findAll()` even
  called `getAllGames()` with **no date and no league filter**, refreshing every
  league from third-party APIs directly inside a user request.
- **Games found for today** → the `needRefresh`-gated background loop (one
  `getLeagueGames` per stale league seen in the day's games, chained on
  `refreshChain`) has been removed from `findByDate` / `findByDateHour`.
- `refreshChain` (the last chained-refresh mechanism in read paths) is deleted.

Why: these call-time refreshes blocked the backend during sequential third-party
schedule fetches and, combined with the 460 MB heap budget
(`NODE_OPTIONS=--max-old-space-size=460`), caused memory-pressure blocks and server
restarts. An empty day is a legitimate result (off-season); the frontend already
handles it (`NoResults` + bounded auto-retry + cooldown).

Data freshness is now entirely the cron jobs' responsibility, unchanged:

- monthly `getAllGames` (1st of month, 1 AM) + monthly teams (1st, 0:30 AM),
- daily per-league refreshes 2 AM–7 AM (MLB, NBA, NFL, NHL, PWHL, WNBA),
- `fetchGamesScores` every 10 minutes (11 AM–2 AM NY) + once at server restart,
- `checkLeagueGamesAvailability` every 12 minutes (0 AM–11 AM LA) — re-triggers a
  league refresh when too few upcoming games are stored,
- `getOldGames` daily at 10 AM (oldies history, one league+year per run).

Manual levers unchanged: `POST /games/refresh/:league` (single league, `forceUpdate`),
`POST /games/refresh/all`, `POST /games/refresh/oldies`. `findByTeam` keeps its
existing refresh, already gated to leagues in season or playoffs.

### Files changed

- `backend/src/games/games.service.ts` — removed empty-path refreshes and today-branch `refreshChain` loops in `findAll` / `findByDate` / `findByDateHour`; deleted `refreshChain`.
- `backend/src/games/tests/games.service.spec.ts` — added read-only route tests (empty result returns without calling `getAllGames`).
- `backend/docs/games/games.service.ts.md` — documented read-only behavior.

---

## Added: Read-only capacity status endpoint

- **New endpoint** `GET /games/capacity/status` (requires API key) — returns a read-only snapshot of the MongoDB storage footprint **without performing any purge**.
- Response fields:
  - `diskUsage`: `{ usedMB, totalMB, percentage }` computed via the same `df` + `$collStats` fallback used by the existing capacity manager.
  - `years[]`: per-year game count (`{ year, count, oldestDate, newestDate }`), oldest → newest.
  - `teamCount`: total number of stored teams.
  - `gameCount`: total number of game documents.
  - `threshold` (0.9 by default) and `actionNeeded` (boolean) for an at-a-glance decision signal before triggering the destructive `POST /games/capacity/check`.
- New `GameService.getCapacityStatus()` and `TeamService.countAllTeams()` helpers.
- Test added in `games.controller.spec.ts`.

### Files changed

- `backend/src/games/games.service.ts` — `getCapacityStatus()` (read-only; wraps `getDiskUsage()`, `getAvailableYears()`, `countDocuments()`, and the new `TeamService.countAllTeams()`; returns safe defaults on any error).
- `backend/src/teams/teams.service.ts` — `countAllTeams()`.
- `backend/src/games/games.controller.ts` — `GET /games/capacity/status` route.
- `backend/src/games/tests/games.controller.spec.ts` — mock + test for `getCapacityStatus`.
- `backend/docs/games/games.controller.ts.md` / `games.service.ts.md` — documented the new endpoint and method.

---

The response message from `POST /games/refresh/oldies` used to list all requested years (e.g. "2026, 2025, 2024, ...") regardless of whether any games were inserted. Years where `added: 0` (all games already existed) cluttered the response.

Now:

- `getLeagueGames` returns `{ added, skippedExisting, skippedMissingTeamData }` when `addMissingOnly: true` (instead of the games array — only the oldies path uses this flag).
- `getOldiesGames` tracks which years had `added > 0` and only includes those in the message.
- When no years had additions, the message reads "completed — no new games were added (all years already up to date)".
- The response also includes `yearsWithAdditions: number[]` for programmatic use.

### Files changed

- `backend/src/games/games.service.ts` — `getLeagueGames` returns stats object when `addMissingOnly`; `getOldiesGames` filters message by years with additions.
- `backend/src/games/tests/games.service.spec.ts` — added tests for filtered message and "already up to date" case.
- `backend/docs/games/games.service.ts.md` — documented new return type.

---

## Added: Timeout + retry on ESPN schedule fetches (`espnAllData.ts`)

ESPN requests inside `getEachTeamSchedule` used raw `fetch` with undici's (very long)
default timeout, so a connect-timeout could block the schedule/oldies refresh for an
unbounded time and produce noisy errors.

- `fetchWithTimeout(url, timeoutMs, options?)` — aborts the request after 15 s using
  the global `AbortController`.
- `fetchWithRetry(url, retries = 1)` — retries once (500 ms backoff) on transient
  errors, then throws so the existing per-saison-type try/catch still captures it.
- The two `fetch` calls in `getEachTeamSchedule` (scoreboard + per-season-type
  schedule) now use `fetchWithRetry`.

- `fetchJsonOrNull(url)` (exported) — wraps the fetch→JSON step with a **fail-open** guarantee: returns parsed JSON for a 2xx JSON response, retries once on `429` (honouring `Retry-After`), and otherwise logs a `[ESPN]` warning with a body preview and returns `null` instead of throwing `SyntaxError` on an HTML/body page. A single bad ESPN response (rate-limit, bot-block, or team-not-found) therefore no longer aborts the whole refresh.


## Added: Closest past/upcoming game dates endpoint (`games.service.ts`, `games.controller.ts`)

New `GET /games/dates/closest` returns `{ previousDate, nextDate }` — the closest
past and upcoming game dates — optionally scoped by `leagues` and/or
`teamSelectedIds`. Implemented with **dedicated helpers** so the endpoint flow is
easy to follow:

- `GameService.getClosestDates({ leagues, teamSelectedIds })` — orchestrator.
- `GameService._buildClosestDatesFilter(leagues, teamSelectedIds)` — builds the
  Mongo filter (comma/space/plus leagues, comma-separated teams, both `$in`).
- `GameService._findClosestGameDate(filter, '$min'|'$max')` — single aggregation
  returning the boundary date or `null`.

Boundary: past is strictly `<` boundary, upcoming is `>=` boundary. The boundary
is the optional `date` query param (`YYYY-MM-DD`); if omitted it defaults to today
(UTC `readableDate`). `previousDate`/`nextDate` are returned as `YYYY-MM-DD` strings.

- `backend/src/games/games.controller.ts` — added `GET /dates/closest`.
- `backend/src/games/games.service.ts` — added `getClosestDates` + 2 private helpers.
- `backend/src/games/tests/games.controller.spec.ts` — controller forwards params.
- `backend/src/games/tests/games.service.spec.ts` — unit tests for `getDateRange`
  and `getClosestDates` (filters, boundary date, source & team scoping, fallbacks).

## Added: League-scoped date range limits (`games.service.ts`, `games.controller.ts`)

`GET /games/dates/range` now accepts an optional `leagues` query param
(comma/space/plus separated, uppercased). When provided, the min/max dates returned
by `GameService.getDateRange(leagues)` are scoped to those leagues via
`league: { $in }` instead of spanning every league.

- `backend/src/games/games.controller.ts` — added `@Query('leagues')` to `getDateRange`.
- `backend/src/games/games.service.ts` — `getDateRange(leagues?)` builds a league-scoped `$match`.
- `backend/src/games/tests/games.controller.spec.ts` — forwards the `leagues` param.

## Added: Progress logging during full league refresh (`games.service.ts`)

`getAllGames` now emits a `console.info` line at every 20 % of leagues processed
(`[getAllGames] progress: 20% (2/10)`), plus the initial list of leagues and a final
`[getAllGames] done`. If a league blocks mid-refresh, the last log line points
directly to it.

## Changed: Season-aware refresh gating for on-demand endpoints (`games.service.ts`)

Avoids calling third-party APIs (ESPN, PWHL) for leagues that are off-season:

- **`GET /games/team/:teamSelectedId` (`findByTeam`)**: when the team has no games, the
  league refresh now only runs if `isCurrentSeason(league, new Date())` or
  `isPlayoffsPeriod(league, new Date())` is true (league dates come from a 10-day cache).
- **`GET /games/date/:gameDate` (`findByDate`)**: on a totally empty DB, it now calls
  `await this.getAllGames(false, new Date(gameDate))` instead of `this.getAllGames()`,
  so `getAllGames` only refreshes leagues whose season/playoffs cover that date (same
  pattern as `findByDateHour`).
- **Cron jobs unchanged**: `cronJob.service.ts` calls `getAllGames()` without a date, so
  no season check applies and monthly/daily crons keep running all year round.
- **`getLeagueGames` no longer propagates provider errors**: the `try/finally` now has a
  `catch` that logs and returns. Without it, a single failing third-party API call
  (timeout / malformed response, common off-season) made `getAllGames` reject and turned
  every dependent route (`/games`, `/games/date/...`, `/games/hour/...`, `/games/team/...`)
  into a 500 — very visible when the frontend config contains a single off-season league.

### Files changed

- `backend/src/games/games.service.ts` — season gate in `findByTeam`; dated refresh in `findByDate`; error swallowing in `getLeagueGames`.
- `backend/docs/games/games.service.ts.md` — documentation updated.

---

## Added: Historical teams fallback for enrichment (`HistoricalTeams.ts`)

Old ("oldies") games involving defunct, relocated or renamed franchises previously
rendered with empty team data because those teams no longer have a living record in the
database. We now provide a **static fallback map** (same pattern as `UniversityLogos`)
keyed by the full `uniqueId` (`'{LIGUE}-{ABBREV}'`, e.g. `'NBA-SEA'`) that carries the
team `label`, `abbrev`, logo, dark logo, colors and optional `record`.

### Behavior

- `GameService._enrichGameWithTeamData` falls back to `HistoricalTeams[id]` when a
  game's `homeTeamId` / `awayTeamId` is not found in the DB `teamsMap`, so old games
  render correct name / logo / colors again.
- This file resolves **enrichment only**. Fetching _new_ historical games still needs the
  numeric ESPN team `id` (a Core API `seasons/{year}/teams` sync) and is out of scope.

### Guards / non-regression

- `GameService._deleteUnlinkedTeams` never deletes teams referenced by `HistoricalTeams`,
  nor teams marked `isActive === false` (they are required to enrich old games).
- `TeamService.generateLeaguesTeamsAndColorsFiles` excludes `HistoricalTeams` keys and
  `isActive === false` teams from `Teams.tsx`, keeping the frontend filter/favorites clean.
- The `Team` schema / `TeamType` / DTOs now expose `isActive?: boolean` (default `true`)
  to support future Core-API import of inactive teams with the same protections.

### Files changed

- `backend/src/utils/HistoricalTeams.ts` — new static fallback map + `HistoricalTeamEntry`.
- `backend/src/games/games.service.ts` — enrichment fallback; `_deleteUnlinkedTeams` guard.
- `backend/src/teams/teams.service.ts` — `Teams.tsx` generation excludes inactive/historical.
- `backend/src/teams/schemas/team.schema.ts`, `backend/src/teams/dto/*.ts`,
  `backend/src/utils/interface/team.ts` — added `isActive?: boolean`.
- `backend/docs/utils/HistoricalTeams.ts.md` — documentation of the new module.

---

Future playoff games that temporarily disappear from an external schedule source are
now protected from flickering. `getLeagueGames()` records the first missing time in
`missingSince`, keeps the game active for 48 hours, and deactivates it only when it
remains absent beyond that period. When the game reappears, the refresh confirms it,
restores `isActive: true`, and clears `missingSince`.

The behavior is limited to current-season refreshes with a successful non-empty fetch;
empty or historical fetches do not deactivate future games.

### Files changed

- `backend/src/games/schemas/game.schema.ts` — added the internal `missingSince` field.
- `backend/src/games/games.service.ts` — added delayed deactivation and reappearance handling.
- `backend/src/games/tests/games.service.spec.ts` — added lifecycle regression tests.
- `backend/docs/games/games.service.ts.md` — documented the grace-period behavior.

## Fixed: PWHL oldies lost shutout scores

PWHL historical imports inferred `FINISHED` only when both scores were different from `0`.
That incorrectly treated valid results such as `0-4` as unfinished and stored null scores.
The importer now uses HockeyTech's official final indicators (`final`, status `4`, or a `Final`
game status), so shutouts and overtime results retain their scores.

---

## Fixed: Oldies refresh crashed on team cleanup (CastError on ObjectId \_id)

### Problem

During the historical oldies refresh, `_deleteUnlinkedTeams` called `teamService.deleteManyByIds` with a
list of textual `uniqueId`s such as `"PWHL-DET"`. The query built `$or: [{ uniqueId: { $in: ids } }, { _id: { $in: ids } }]`,
so those plain strings were also pushed into `$in` on the ObjectId `_id` field. Mongoose then threw
`CastError: Cast to ObjectId failed for value "PWHL-DET" at path "_id" for model "Team"`, aborting the
cleanup right after teams were detected as unlinked (reproduced on every season 2026 down to 2019 in the logs).

### Solution

`deleteManyByIds` now only includes the `_id` branch for ids that are valid 24-char hex ObjectIds.
Plain textual uniqueIds (`"PWHL-DET"`, `"NHL-BOS"`, ...) are matched via `uniqueId` only, so the query
never casts a non-hex string into an ObjectId.

### Files changed

- `backend/src/teams/teams.service.ts` — filter valid ObjectIds before adding the `_id` branch in `deleteManyByIds`.
- `backend/src/teams/tests/teams.service.spec.ts` — updated `deleteManyByIds` tests + new regression test for textual ids.

---

## Fixed: MLB/MLS future games disappeared after the data update (crash between deactivating and re-writing)

### Problem

When refreshing a league (MLB, MLS, ...), the `getLeagueGames` service first **deactivated all future games** (`isActive:false`)and _then_ re-fetched/re-wrote the season. If the server **crashed/restarted** between these two steps (the very large oldies refreshes could trigger one), every upcoming game of that league was left `isActive:false` and never re-inserted. Result:the **Programme du jour** tab showed **No results** for 2026 in both MLB and MLS, until a manual league refresh succeeded.

### Solution

1. **Reordered the refresh**:the season is now fetched and the future games re-inserted `isActive:true` **before** any deactivation runs.
2. **Selective deactivation** (safe-replace): only the stale future games absent from the fresh season (matched by `uniqueId`) are deactivated, never blindly per date range.

3. **Empty-fetch guard**:if the fetch returns zero games, no deactivation happens (the league is never blanked on a crash or failed fetch..

4. **Bound the oldies cron**:the daily oldies refresh now processes **one random year per tick** (instead of up to 11 years at once) and has an **anti-reentrancy guard**,cutting the per-tick work volume that could trigger Render restarts during the data update.

### Files changed

- `backend/src/games/games.service.ts` — crash-safe reordered / selective / empty-guarded deactivation in `getLeagueGames`.
- `backend/src/cronJob/cronJob.service.ts` — one-random-year-per-tick oldies refresh + anti-reentrancy guard.

---

## Fixed: Oldies historical import now allows null scores for past games (cron fills them later)

### Problem

When recovering historical data via `POST /games/refresh/oldies?year=...&league=...`, games with null scores were rejected
even though they were valid completed matches. The strict validation required both home and away scores to be present, which
prevented leagues like MLS, NWSL, and Olympic games from being imported when score data was initially unavailable.
The log showed: `[Oldies] Skipping MLS-TOR-693036 ... because team/score data is incomplete...`.

### Solution

Split the validation into two concerns:

1. **Team requirement** (strict): Both home and away teams must be present. Games without proper team data are still rejected.
2. **Score requirement** (flexible for past games):
   - **Past games** (startTimeUTC < now): Null scores are allowed. The cron's `fetchGamesScores()` will fill them in later.
   - **Future games** (startTimeUTC ≥ now): Rejected to prevent scheduled games from polluting historical data.

### Changes

- **`GameService.getLeagueGames(params)` with `addMissingOnly: true`** (`backend/src/games/games.service.ts`, lines 485–510):
  - Removed strict score validation for past games;
  - Added date-based filtering to reject future scheduled games;
  - Allows historical matches with pending scores to be persisted and filled by the cron later.
- **Unit tests** (`backend/src/games/tests/games.service.spec.ts`):
  - Added regression test: past games with null scores are inserted;
  - Added regression test: future scheduled games are rejected.
- **Documentation** (`backend/docs/games/games.service.ts.md`):
  - Updated `getLeagueGames()` section to document the new validation logic.

### Result

Historical oldies recovery now successfully imports valid matches from all leagues, even when score data is initially pending.
The cron's `fetchGamesScores()` subsequently fills in the scores in a separate pass, eliminating the skip warnings.

### Verification

- Unit tests pass: 2 new regression tests confirm past-game insertion and future-game rejection.
- `npm run test -- --testPathPattern=games.service.spec` passes all tests.

---

## Changed: ColorsTeam / UniversityLogos regeneration is now additive-only (no deleted lines)

### Purpose

`generateLeaguesTeamsAndColorsFiles()` in `backend/src/teams/teams.service.ts` rewrote the
`ColorsTeam.tsx`/`ColorsTeam.ts` and `UniversityLogos.tsx`/`UniversityLogos.ts` files from scratch,
**overwriting** the whole file and therefore **deleting** any entry that was no longer produced by the
current team data. The requirement is that updating either of these two files must never remove a line —
only **add** new entries or **update** existing ones.

### Changes

- `backend/src/teams/teams.service.ts`:
  - added small helpers `readExistingFile()`, a block parser, and `mergeGeneratedEntries()`;
  - the ColorsTeam and UniversityLogos generation now merges freshly generated entries with the existing
    file content (additive/update-only) instead of replacing the file wholesale;
  - the same merge is applied to both the frontend mirrors (`frontend/constants/*.tsx`) and the backend
    mirrors (`backend/src/utils/*.ts`).
- `updateLeagues.js` (root): the `UniversityLogos.tsx` update now also merges with existing content so it
  does not delete previously stored logos, only adding or updating entries.
- Restored the previously-dropped `ColorsTeam` entries (`NCAAB-BUT`, `NCAAF-SIU`, `NCAAF-UND`) in both
  `backend/src/utils/ColorsTeam.ts` and `frontend/constants/ColorsTeam.tsx`.

### Result

Regenerating `ColorsTeam` or `UniversityLogos` (from the backend generator or the `updateLeagues.js` script)
no longer deletes lines: existing entries are preserved (or updated), and only new entries are added.

### Verification

- `tsc --noEmit` clean; Jest backend suite passes.
- `git diff` confirms ColorsTeam has no removed entries (only adds/updates) and UniversityLogos contains no
  truly-deleted keys (every removed line is an update).

---

## Added: oldies recovery never overwrites existing matches (only adds missing ones)

### Purpose

When re-running `POST /games/refresh/oldies?year=...&league=...` (or the historical cron), the oldies
path previously went through `getLeagueGames` → `create()`, which **overwrites** every already-stored game
whose `uniqueId` already exists in the DB. We now make oldies updates **additive only**: already-present matches
are left untouched, and only genuinely missing matches are inserted.

### Changes

- **`GameService.getLeagueGames(params)`** (`backend/src/games/games.service.ts`) — new `addMissingOnly: boolean = false` option:
  when `true` (oldies path only), the normal refresh path is unchanged:
  - the set of fetched `uniqueId`s already present in the DB is queried once;
  - games that already exist are **skipped** (never overwritten) when they are the **same match** — i.e. the
    `uniqueId` matches **AND** both the home score and the away score equal the stored ones;
  - if the `uniqueId` exists butt the scores differ (or are missing**, the game is treated as a stale/different result and
    **refreshed\*\* via `create()` instead of being skipped;
  - games missing a well-defined **home and away team** data (`homeTeamId`/`homeTeamShort`/`homeTeam`
    and `awayTeamId`/`awayTeamShort`/`awayTeam`) or missing a home/away score are skipped with a warning log;
  - only complete, missing games are created.
    Logs added / skipped counts.
- **`GameService.getOldiesGames(...)`** now passes `addMissingOnly: true` when calling `getLeagueGames`.
- Added unit tests in `backend/src/games/tests/games.service.spec.ts` (only-create-missing behavior; same-id+score guard; home/away data + score guard; flag passthrough).

### Result

Updating a year for a league never wipes or degrades existing match data anymore; it purely fills the
gaps by adding only the missing (complete) matches.

### Verification

`tsc --noEmit` clean; Jest suites pass (84 tests).

---

## Fixed: stale active PWHL game keeps triggering the scores fetch cycle on every start

### Problem

The backend logged `[fetchGamesScores] Fetching scores for PWHL on 2026-05-11...` at every server
start / cron run. A PWHL game stuck in the DB (`isActive: true`, non‑terminal status, started months
ago) matched `fetchGamesForLiveScoreUpdate(2)` forever, and since its final result can no longer be
recovered from the source, the recovery cycle re‑detected it each time.

### Changes

- **`GameService.removeStaleUnresolvedGames(maxAgeDays?)`** (`backend/src/games/games.service.ts`, new):
  purges games that are still `isActive: true`, started more than the max age ago (default 90 days),
  and whose `gameStatus` is not `FINISHED`/`FINAL`/`CANCELLED`/`POSTPONED`.
- New configurable `GameService.staleGameMaxAgeDays = 90`.
- `fetchGamesScores()` now calls `removeStaleUnresolvedGames()` at the end of the cycle, next to the
  existing `removeOldGamesWithoutScore()`.
- Added unit tests in `backend/src/games/tests/games.service.spec.ts`.

### Result

Stale, unresolvable active games are purged after ~3 months; the recurring `Fetching scores...` log
for those games disappears.

---

## Added: unit tests for the season-aware recovery features

### Purpose

Prevent regressions on the PWHL historical recovery, the `getOldiesGames` multi-year loop,
and the season-aware oldies cron.

### Added

- **`backend/src/games/tests/games.service.spec.ts`** — new `describe` blocks:
  - `getSeasonStatus`: past complete/incomplete seasons, current season always `complete`,
    PWHL pre-2024 short-circuit (no fetch / no DB count).
  - `getOldiesGames`: throws on out-of-range explicit year, loops over the last 5 seasons when
    no year is given, and processes a single explicit year with a league filter.
  - The `mockGameModel` now also exposes `countDocuments`.
- **`backend/src/cronJob/tests/cronJob.service.spec.ts`** (new file) — `CronService.getOldGames`:
  refreshes the current season even when `complete`, skips a past complete season without
  refreshing, and refreshes a past incomplete season. Uses a deterministic `Math.random`.

### Verification

`tsc --noEmit` clean; ESLint clean on the new/edited spec files; Jest suites pass.

---

## Added: cron oldies refresh is season-aware (dry-run comparison, no-op when complete)

### Purpose

The daily `getOldGames` cron used to pick a random year+league and unconditionally refresh
that season, even when the DB already had every game. It is now aware of what it still lacks.

### Changes

- **`GameService.getSeasonStatus(league, season?)** (`backend/src/games/games.service.ts`):
  does a **dry run** — it fetches a league+season's games from the source (same pipeline as a
  real refresh) **without saving anything** — then compares the number of obtained games against
  how many of those `uniqueId`s are already stored in the DB. Returns
  `{ league, season, obtained, stored, complete }`. It also reports `isCurrentSeason`:
  a season is the current/upcoming one when no `season`is given, or when`isCurrentSeason`
  matches for a representative date in that season (June 30). **For the current season the
  comparison is not trusted** (`complete`is always`true`) because a partial live DB is normal.
- **`GameService.\_fetchUniqueGames(league, season?)** (new private helper): extracts the
  fetch + flatten + `uniqueId`deduplication logic previously inlined in`getLeagueGames`, and
  is now shared by `getLeagueGames`(which saves) and`getSeasonStatus` (which doesn't).
- **`CronService.getOldGames`** (`backend/src/cronJob/cronJob.service.ts`): now
  1. picks a **random league**;
  2. loops over the last `maxYearBeforeDelete` years, most recent first;
  3. for each year, calls `getSeasonStatus`:
     - **current/upcoming season** → always refreshed (it is still in progress);
     - **past season** and `complete` (obtained counts == DB counts) → **skipped without
       modifying anything**, move to the next year;
     - **past season** and not complete → that year is refreshed via `getOldiesGames`;
  4. **if every year was already complete, it finishes without any modification**.

### Result

The cron avoids re-fetching **past** seasons whose games are already fully stored, and only
refreshes the past years where some games are missing. The **current season is always
refreshed** (a partial DB is expected mid-season). The PWHL pre-2024 years are naturally
treated as "complete" (they are a no-op).

---

## Added: `refresh/oldies` without a year loops over the last N seasons

### Purpose

`GET`/`POST /games/refresh/oldies` previously required a mandatory `year` query parameter;
omitting it raised a `400` error (`NaN`). It is now optional.

### Changes

- In `GameService.getOldiesGames(yearStr?, leagueParam?)` (`backend/src/games/games.service.ts`),
  when `year` is omitted/blank the method loops over the last `maxYearBeforeDelete` seasons
  (5 years), from the most recent to the oldest allowed, instead of requiring a single year.
  An explicit `year` still triggers the historical limit validation and processes a single year.
- `GamesController.refreshOldies` now types `year` as optional (`@Query('year') year?: string`).

### Result

`POST /games/refresh/oldies?league=PWHL` (no year) now recovers PWHL data for the last 5 years,
while `POST /games/refresh/oldies?year=2024&league=PWHL` still targets a single year.

### Note: PWHL pre-2024 seasons are a no-op

The PWHL debuted in 2024. `getLeagueGames` now early-returns (logs + exits) when it is called
for `League.PWHL` with a `season` earlier than 2024, so looping over the last 5 years for PWHL
silently skips the years 2020-2023 instead of making pointless API calls.

---

## Fixed: PWHL previous-season results could never be recovered

### Problem

Requesting past seasons via the `refresh/oldies` endpoint (or the cron job) returned no
PWHL data. In `backend/src/utils/fetchData/hockeyData.ts`, the PWHL branch of
`fetchGamesData()` called the schedule API **without** a `season_id` query parameter, so the
API fell back to its default season. The current default is `season_id=10` (`2026-27
Pre-Season`) whose schedule is **empty**, and the `season` (year) parameter was never
translated into a HockeyTech `season_id` — so previous years produced zero games.

### Changes

- `fetchGamesData()` now resolves the requested year to the relevant PWHL `season_id`(s) and
  appends `&season_id=...` to the schedule request. Without a year, it resolves the season
  that is currently active (or the earliest upcoming season if we are between seasons) and
  fetches all of its phase‑specific `season_id`s (pre‑season, regular, playoffs), passing each
  `season_id` to the schedule request to avoid the empty default pre‑season feed.
- Added `HockeyData.getPWHLSeasons()` (fetches the PWHL seasons list) and
  `HockeyData.getPWHLSeasonIds(year?)` which maps:
  - a calendar `year` → every season whose date span overlaps that year (a PWHL season spans
    two years, e.g. `2024` → `2024 Regular` + `2024 Playoffs` + `2024-25 Regular`);
  - no year → resolve the current/upcoming season and fetch all its phase‑specific `season_id`s
    (pre‑season, regular, playoffs); if the current date falls between seasons, pick the earliest
    upcoming season and return all of its phases.
- In `getPWHLTeamschedule()`, team‑schedule queries now match `home_team_code` and
  `visiting_team_code` **case‑insensitively**, so `MTL` matches `mtl` and vice‑versa.
- In `getPWHLTeams()`, the standings request now uses the correct season: it picks the
  regular season covering today (or, for pre‑season dates, the most recent regular season
  that has already ended), instead of blindly using the season id that the teams feed
  advertises. This guarantees standings are always read from a season that actually has a
  result board.
- Game status classification now follows HockeyTech's official final markers:
  `final === '1'`, `status === '4'` or a `Final` status string, matching the checklist.

### Result

`POST /games/refresh/oldies?year=2024&league=PWHL` (and equivalent 2025/2026 requests) now
returns PWHL results, and normal refreshes no longer silently return an empty schedule during
the off-season / pre-season period. Team schedules now correctly resolve the covering
`season_id` (including pre-season), match team codes case-insensitively, and PWHL team
standings come from the regular season that actually has a result board.

---

## Fixed: Live games being marked as FINISHED (e.g. WNBA halftime)

### Problem

A WNBA game at halftime (match id `401857125`) was incorrectly displayed as finished. The bug had two root causes in `backend/src/utils/fetchData/espnAllData.ts`:

1. **Regex false positive on `HALFTIME`**: The status detection regexes used `/final|completed|post|full|time|finished/i`. The `time` alternative matched ESPN's `STATUS_HALFTIME` (and `STATUS_HALFTIME` variants), causing `isFinal` to be `true` for games that were merely at halftime.

2. **`gameStatus` forced to `FINISHED` when both scores present**: In `getEachTeamSchedule`, the `gameStatus` IIFE returned `'FINISHED'` whenever both team scores were non-null, without checking the explicit status. A live game with a score (e.g. 35-30 at halftime) was therefore saved as `FINISHED`.

### Changes

- Removed the `time` alternative from the three final-status detection regexes in `getESPNScores` (both the scoreboard path and the summary/detail path) and in `getESPNGameScore`. The regexes are now `/final|completed|post|full|finished/i`.
- Updated the `gameStatus` IIFE in `getEachTeamSchedule` to return a human-readable status for any explicit `STATUS_*` value instead of defaulting to `FINISHED` whenever both scores are present. Explicit `STATUS_FINAL`/`STATUS_FULL_TIME` still map to `FINISHED`, and `STATUS_POSTPONED`/`STATUS_CANCELLED` are preserved.

### Result

A game at halftime now resolves to a live status (e.g. `Halftime`) instead of `FINISHED`, and its scores are no longer forced to `0`.

## Added: backend documentation for AI consumption

### Purpose

The backend now has a documentation set under [docs](./docs/) that mirrors the frontend documentation approach.

### Added files

- [docs/README.md](./docs/README.md)
- [docs/app.module.ts.md](./docs/app.module.ts.md)
- [docs/app.controller.ts.md](./docs/app.controller.ts.md)
- [docs/app.service.ts.md](./docs/app.service.ts.md)
- [docs/main.ts.md](./docs/main.ts.md)
- [docs/games/games.controller.ts.md](./docs/games/games.controller.ts.md)
- [docs/games/games.service.ts.md](./docs/games/games.service.ts.md)
- [docs/teams/teams.controller.ts.md](./docs/teams/teams.controller.ts.md)
- [docs/teams/teams.service.ts.md](./docs/teams/teams.service.ts.md)
- [docs/auth/api-key.guard.ts.md](./docs/auth/api-key.guard.ts.md)
- [docs/cronJob/cronJob.service.ts.md](./docs/cronJob/cronJob.service.ts.md)
- [docs/utils/utils.ts.md](./docs/utils/utils.ts.md)


## Final: end-to-end verification of D1 refresh, purge and game cascade

### End-to-end results

- **POST /teams/refresh (D1 only, first full run):** DB team count 0 → **1352**. Per-league drain verified against the ESPN roster: **NCAAF 763 → 239** and **NCAAB 445 → 14**; **NCCABB 431 teams** dropped (14 remain, true D1 clubs). Safety rules unchanged: no HistoricalTeams, never `isActive === false`.
- **`isD1Groups()`** filters only parent group ids (`NCAAF 80/81`, etc.); live probe confirmed Nashville, Buffalo and AppState are D1 and present.
- **Live probe (pre-POST):** game counts (NCAAF 797, NCAAB 2411, NCAAMH 945, NHL 1263, NWSL 16, MLS 90, NCAAWH 582) were captured for the cascade baseline.
- **POST /games/refresh/all:** completed (16/16 leagues); HTTP capture and backend log confirmed the full refresh ran with ESPN RPS back-off, then the cascade walked the purge queue and ended with `[getAllGames] done`.
- **Cascade outcome (post-run /games/league counts):** **NCAAF 797 → 898** (+273 fresh games − 172 games of the 524 purged NCAAF teams), i.e. the purged ids walked the cascade one league at a time (`takeLastPurgedNonD1Ids(league)`) with no cross-league leak to NHL/NWSL/SPLL/NCAAMH/NCAWH. NCCABB had no games (0) so nothing to cascade; NCAAMH/NCAWH/NHL/NWSL/MLS untouched.
- **Backend health:** `/teams/leagues` → HTTP 200; process still running (`backend4.log`).
- **Unit tests:** `npx jest --runInBand` → **250 passed, 10 suites** (incl. 20 cronJob tests + 8 /games/league tests).
- **Repo state:** only the intentional new files are modified (`backend/src/teams/teams.service.ts`, `backend/src/games/games.service.ts`, `backend/src/utils/fetchData/espnAllData.ts`) plus `backend/docs/...` and `backend/CHANGELOG_ARCHITECTURE.md`; old pending-file, logo and color refactor leftovers were reverted to HEAD; frontend untouched.

### Notes

- ESPN league-key resolution helpers (`resolveESPNLeagueKeys`, `getESPNLeagueKeyForTeamId`) were removed with the pending file; the cascade and tests were revalidated against this new path.
- External ESPN API key returns `403` from outside (credential/network constraint, not code): NCCABB D1 set (``14` teams) verified through backend API (`/teams/league/NCCABB`).
- Prettier formatting was aligned (`backend/src/games/games.service.ts`).
- `POST /games/refresh/all` is throttled to one run per hour; subsequent runs run `getLeagueGames` per league and cascade each league separately.

### Benefit

These docs explain the purpose of each backend module and its main responsibilities so AI assistants and future contributors can understand the architecture more quickly.
