import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class Game extends Document {
  @Prop({ required: true, unique: true, index: true })
  uniqueId: string;

  @Prop({ index: true })
  league: string;

  @Prop({ index: true })
  gameDate: string;

  @Prop({ index: true })
  startTimeUTC: string;

  @Prop({ default: true })
  isActive: boolean;

  @Prop()
  homeTeamId: string;

  @Prop()
  homeTeamESPNId?: string;

  @Prop()
  awayTeamId: string;

  @Prop()
  awayTeamESPNId?: string;

  @Prop({ index: true })
  teamSelectedId: string;

  @Prop()
  homeTeamScore: number;

  @Prop()
  awayTeamScore: number;

  @Prop()
  homeTeam: string;

  @Prop()
  homeTeamShort: string;

  @Prop()
  homeTeamLogo: string;

  @Prop()
  homeTeamLogoDark: string;

  @Prop()
  homeTeamRecord: string;

  @Prop()
  awayTeam: string;

  @Prop()
  awayTeamShort: string;

  @Prop()
  awayTeamLogo: string;

  @Prop()
  awayTeamLogoDark: string;

  @Prop()
  awayTeamRecord: string;

  @Prop()
  arenaName: string;

  @Prop()
  placeName: string;

  @Prop()
  updateDate: string;

  @Prop()
  urlLive: string;

  @Prop()
  selectedTeam: boolean;

  @Prop()
  gameStatus: string;

  @Prop()
  gameClock: string;

  @Prop()
  gamePeriod: number;

  /**
   * Normalized ending type when a finished game went beyond regulation
   * (e.g. `"OT"`, `"2OT"`, `"SO"`, `"AET"`, `"PEN"`, `"11 INN"`). Stored
   * separately from `gameStatus` so terminal-status checks (`FINISHED` /
   * `TERMINAL_GAME_STATUSES`) remain untouched across every sport.
   */
  @Prop()
  gameEndType?: string;

  @Prop()
  seriesSummary: string;

  @Prop()
  seriesStatus: string;

  /**
   * Season phase of the fixture as reported by the provider: 1 = preseason,
   * 2 = regular season, 3 = playoffs (ESPN `seasonType` / NHL `gameType`).
   * Every schedule mapping already computes it; persisting it here lets read
   * paths decide whether the playoff series label may replace the season
   * record in the response (`_enrichGameWithTeamData()` / the phase grouping
   * of `_freezeSeasonRecords()`). Documents stored before this prop existed
   * fall back to a content check on the series label.
   */
  @Prop()
  recordSeasonType?: number;

  /**
   * ISO-8601 string (UTC) of when `gameClock` / `gamePeriod` / scores / status last
   * actually **changed value**, as opposed to `updateDate`, which is rewritten on
   * every live sync whether or not anything moved. The frontend needs this to tell
   * a genuinely finished game from a live one whose feed has gone silent (clock
   * frozen for minutes while the match is really over).
   */
  @Prop()
  dataChangedAt?: string;

  /**
   * Internal guard for the grace period: set when a *future* game (e.g. a playoff
   * game 5/6/7 that is "if necessary") temporarily disappears from the external
   * source. The game stays active until it has been missing for `gracePeriodHours`,
   * avoiding a flicker (disappear then reappear) when the source data is transient.
   * ISO-8601 string (UTC) of when it was first observed missing.
   */
  @Prop()
  missingSince?: string;
}

export const GameSchema = SchemaFactory.createForClass(Game);

GameSchema.index({
  isActive: 1,
  gameDate: 1,
  league: 1,
  startTimeUTC: 1,
});

// Per-team lookups (recent form, day views, orphan-team cleanup) filter on
// `homeTeamId`/`awayTeamId`, which are plain props with no index of their own.
// Without these two compound indexes the `$or` query degenerates into a full
// collection scan on every request, since the sort on `startTimeUTC` and the
// `before` bound can then only be applied in memory.
GameSchema.index({ isActive: 1, homeTeamId: 1, startTimeUTC: -1 });
GameSchema.index({ isActive: 1, awayTeamId: 1, startTimeUTC: -1 });

// Per-team ACTIVE game counts, backing `GET /teams?minGames=…`
// (`TeamService.countActiveGamesByTeam()`). The aggregation
// `{ $match: { isActive: true, recordSeasonType: { $ne: 1 } } }` +
// `{ $group: { _id: '$teamSelectedId' } }` is then served straight from this
// index, so counting a team's games never reads a single game document.
// `recordSeasonType` is part of the index because the `$ne` filter (which drops
// preseason games) has to be evaluated there; without it every active game
// document would be fetched just to check its phase and then be grouped.
GameSchema.index({ isActive: 1, teamSelectedId: 1, recordSeasonType: 1 });

// Serves `filterGames()` when it is called with a league + date range +
// teamSelectedId: Mongo can then satisfy the whole `$match`/`$sort` from the
// index instead of scanning and filtering the result set in memory.
GameSchema.index({
  isActive: 1,
  league: 1,
  gameDate: 1,
  teamSelectedId: 1,
  startTimeUTC: 1,
});
