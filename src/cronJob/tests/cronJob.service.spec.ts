import { Test, TestingModule } from '@nestjs/testing';
import { GameService } from '../../games/games.service';
import { RefreshTimestampService } from '../../games/refresh-timestamps.service';
import { TeamService } from '../../teams/teams.service';
import { League, LOGO_ONLY_LEAGUES } from '../../utils/enum';
import * as utils from '../../utils/utils';
import { CronService } from '../cronJob.service';

describe('CronService', () => {
  let service: CronService;

  const mockTeamService = {
    getTeams: jest.fn(),
  };

  const mockGameService = {
    maxYearBeforeDelete: 7,
    getSeasonStatus: jest.fn(),
    getOldiesGames: jest.fn(),
    fetchGamesScores: jest.fn().mockResolvedValue([]),
    getLeagueGames: jest.fn().mockResolvedValue([]),
    refreshCurrentSeasonRecords: jest
      .fn()
      .mockResolvedValue({ leagues: [League.NHL], updatedTeams: 2 }),
    finalizeFinishedSeasonRecords: jest.fn().mockResolvedValue({
      leagues: [League.NHL],
      gamesUpdated: 10,
      teamsReset: 32,
    }),
    getAllGames: jest.fn().mockResolvedValue([]),
    purgeStaleTeamsWithoutGames: jest.fn(),
    removeDuplicatesAndOlds: jest.fn().mockResolvedValue({ success: true }),
    isScoreRecoveryRunning: false,
    refreshUndecidedPlayoffSeries: jest.fn().mockResolvedValue({
      updated: 0,
      series: [],
    }),
    // Mocked Mongoose model: chainable find/sort/limit/lean/exec returning [].
    // Empty array per league → rotation calls needRefresh(league, { data: [] }),
    // which returns true (nothing stored → refresh needed).
    gameModel: {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue([]),
            }),
          }),
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue([]),
          }),
        }),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([]),
        }),
      }),
      updateMany: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
      }),
    },
  };

  const mockRefreshTimestampService = {
    pruneOldTimestamps: jest.fn().mockResolvedValue(0),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CronService,
        { provide: TeamService, useValue: mockTeamService },
        { provide: GameService, useValue: mockGameService },
        {
          provide: RefreshTimestampService,
          useValue: mockRefreshTimestampService,
        },
      ],
    }).compile();

    service = module.get<CronService>(CronService);
  });

  describe('refresh timestamp retention', () => {
    it('prunes old refresh timestamps once called by the daily cron', async () => {
      mockRefreshTimestampService.pruneOldTimestamps.mockResolvedValueOnce(3);
      const consoleSpy = jest.spyOn(console, 'info').mockImplementation();

      await service.pruneRefreshTimestamps();

      expect(
        mockRefreshTimestampService.pruneOldTimestamps,
      ).toHaveBeenCalledTimes(1);
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('deleted 3 old record(s)'),
      );
      consoleSpy.mockRestore();
    });

    it('logs pruning failures without rejecting the scheduled job', async () => {
      mockRefreshTimestampService.pruneOldTimestamps.mockRejectedValueOnce(
        new Error('database unavailable'),
      );
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

      await expect(service.pruneRefreshTimestamps()).resolves.toBeUndefined();

      expect(consoleSpy).toHaveBeenCalledWith(
        '[Cron] Error pruning old refresh timestamps:',
        expect.any(Error),
      );
      consoleSpy.mockRestore();
    });
  });

  describe('getOldGames', () => {
    it('picks a year strictly between minYear and currentYear - 1 (never currentYear)', async () => {
      const currentYear = new Date().getFullYear();
      // Select the first league and max random float (0.999999) -> must map to currentYear - 1
      jest
        .spyOn(Math, 'random')
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(0.999999);

      mockGameService.getSeasonStatus.mockResolvedValue({
        league: League.NFL,
        season: currentYear - 1,
        obtained: 3,
        stored: 2,
        complete: false,
        isCurrentSeason: false,
      });

      await service.getOldGames();

      // Must be called with currentYear - 1, not currentYear
      expect(mockGameService.getSeasonStatus).toHaveBeenCalledWith(
        expect.any(String),
        currentYear - 1,
      );
      expect(mockGameService.getOldiesGames).toHaveBeenCalledWith(
        String(currentYear - 1),
        expect.any(String),
      );
      (Math.random as any).mockRestore();
    });

    it('should skip a past complete season without refreshing it', async () => {
      // Select the first league and the first (past) year in the range (minYear).
      jest.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0);

      // All seasons complete (including past ones) -> nothing to refresh
      mockGameService.getSeasonStatus.mockResolvedValue({
        obtained: 3,
        stored: 3,
        complete: true,
        isCurrentSeason: false,
      });

      // Stub console to avoid noise
      const consoleSpy = jest.spyOn(console, 'info').mockImplementation();

      await service.getOldGames();

      // No season was refreshed because all years are already complete & past
      expect(mockGameService.getOldiesGames).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'no modification; will be retried on a later day',
        ),
      );

      consoleSpy.mockRestore();
      (Math.random as jest.Mock).mockRestore();
    });

    it('should refresh a past incomplete season', async () => {
      const currentYear = new Date().getFullYear();
      const minYear = currentYear - mockGameService.maxYearBeforeDelete;
      // Select the first league and minYear: random = 0
      jest.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0);

      // Past season incomplete -> it is refreshed
      mockGameService.getSeasonStatus.mockResolvedValue({
        league: League.NFL,
        season: minYear,
        obtained: 3,
        stored: 2,
        complete: false,
        isCurrentSeason: false,
      });

      await service.getOldGames();

      expect(mockGameService.getOldiesGames).toHaveBeenCalledWith(
        String(minYear),
        expect.any(String),
      );
      (Math.random as jest.Mock).mockRestore();
    });

    it('calls refreshUndecidedPlayoffSeries after the oldies refresh', async () => {
      jest.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0);

      mockGameService.getSeasonStatus.mockResolvedValue({
        league: League.NFL,
        season: new Date().getFullYear() - 1,
        obtained: 3,
        stored: 2,
        complete: false,
        isCurrentSeason: false,
      });

      await service.getOldGames();

      expect(
        mockGameService.refreshUndecidedPlayoffSeries,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockGameService.refreshUndecidedPlayoffSeries,
      ).toHaveBeenCalledWith(10);
      (Math.random as jest.Mock).mockRestore();
    });
  });

  describe('team records refresh crons', () => {
    beforeEach(() => {
      (service as any).isRefreshingTeamRecords = false;
      (service as any).isRotatingLeagueInProgress = false;
      (service as any).isFetchingOldiesInProgress = false;
      mockGameService.isScoreRecoveryRunning = false;
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('runs the morning slot and delegates to refreshCurrentSeasonRecords', async () => {
      jest.useFakeTimers();
      // 13:00Z = 06:00 America/New_York (EDT)
      jest.setSystemTime(new Date('2026-09-13T13:00:00Z'));

      await service.refreshTeamRecordsMorning();

      expect(mockGameService.refreshCurrentSeasonRecords).toHaveBeenCalledTimes(
        1,
      );
      expect((service as any).isRefreshingTeamRecords).toBe(false);
    });

    it('runs the afternoon slot too', async () => {
      jest.useFakeTimers();
      // 20:00Z = 16:00 America/New_York (EDT)
      jest.setSystemTime(new Date('2026-09-13T20:00:00Z'));

      await service.refreshTeamRecordsAfternoon();

      expect(mockGameService.refreshCurrentSeasonRecords).toHaveBeenCalledTimes(
        1,
      );
    });

    it('does nothing when a heavy league refresh is running', async () => {
      (service as any).isRotatingLeagueInProgress = true;

      await service.refreshTeamRecordsMorning();

      expect(
        mockGameService.refreshCurrentSeasonRecords,
      ).not.toHaveBeenCalled();
    });

    it('does not overlap itself', async () => {
      (service as any).isRefreshingTeamRecords = true;

      await service.refreshTeamRecordsAfternoon();

      expect(
        mockGameService.refreshCurrentSeasonRecords,
      ).not.toHaveBeenCalled();
    });

    it('releases the reentrancy flag when the refresh throws', async () => {
      mockGameService.refreshCurrentSeasonRecords.mockRejectedValueOnce(
        new Error('dbStats unavailable'),
      );
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

      await service.refreshTeamRecordsMorning();

      expect(mockGameService.refreshCurrentSeasonRecords).toHaveBeenCalledTimes(
        1,
      );
      expect((service as any).isRefreshingTeamRecords).toBe(false);
      consoleSpy.mockRestore();
    });
  });

  describe('finalizeFinishedSeasonRecords cron', () => {
    beforeEach(() => {
      (service as any).isFinalizingSeasonRecords = false;
      (service as any).isRotatingLeagueInProgress = false;
      (service as any).isFetchingOldiesInProgress = false;
      mockGameService.isScoreRecoveryRunning = false;
    });

    it('delegates to GameService.finalizeFinishedSeasonRecords', async () => {
      await service.finalizeFinishedSeasonRecords();

      expect(
        mockGameService.finalizeFinishedSeasonRecords,
      ).toHaveBeenCalledTimes(1);
      expect((service as any).isFinalizingSeasonRecords).toBe(false);
    });

    it('does nothing when a heavy league refresh is running', async () => {
      (service as any).isRotatingLeagueInProgress = true;

      await service.finalizeFinishedSeasonRecords();

      expect(
        mockGameService.finalizeFinishedSeasonRecords,
      ).not.toHaveBeenCalled();
    });

    it('does not overlap itself', async () => {
      (service as any).isFinalizingSeasonRecords = true;

      await service.finalizeFinishedSeasonRecords();

      expect(
        mockGameService.finalizeFinishedSeasonRecords,
      ).not.toHaveBeenCalled();
    });

    it('releases the reentrancy flag when the run throws', async () => {
      mockGameService.finalizeFinishedSeasonRecords.mockRejectedValueOnce(
        new Error('db down'),
      );
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

      await service.finalizeFinishedSeasonRecords();

      expect(
        mockGameService.finalizeFinishedSeasonRecords,
      ).toHaveBeenCalledTimes(1);
      expect((service as any).isFinalizingSeasonRecords).toBe(false);
      consoleSpy.mockRestore();
    });
  });

  describe('onModuleInit', () => {
    it('does not start a full league refresh during startup', async () => {
      jest.useFakeTimers();
      try {
        await service.onModuleInit();
        await jest.advanceTimersByTimeAsync(120000);

        expect(mockGameService.fetchGamesScores).toHaveBeenCalled();
        expect(mockGameService.getAllGames).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('refreshLeaguesOneByOne (league rotation)', () => {
    beforeEach(() => {
      (service as any).rotationDayKey = '';
      (service as any).rotatingLeagueCursor = 0;
      (service as any).rotatingLeaguesDone = false;
      (service as any).isRotatingLeagueInProgress = false;
      (service as any).isScoreRefreshPending = false;
      mockGameService.isScoreRecoveryRunning = false;
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('does not run during the 4 AM-11 AM NY suspension', async () => {
      jest.useFakeTimers();
      // 08:00Z = 04:00 America/New_York (EDT) — suspension begins
      jest.setSystemTime(new Date('2026-09-13T08:00:00Z'));

      await service.refreshLeaguesOneByOne();

      expect(mockGameService.getLeagueGames).not.toHaveBeenCalled();
    });

    it('resumes after the 11 AM NY suspension', async () => {
      jest.useFakeTimers();
      // 16:00Z = 12:00 America/New_York (EDT) — window closed
      jest.setSystemTime(new Date('2026-09-13T16:00:00Z'));

      await service.refreshLeaguesOneByOne();

      expect(mockGameService.getLeagueGames).toHaveBeenCalledWith(
        expect.objectContaining({ league: League.NHL, skipCascade: false }),
      );
    });

    it('refreshes ONE league per tick in enum order (season-gated)', async () => {
      jest.useFakeTimers();
      // 06:00Z = 02:00 America/New_York (EDT) — outside the suspension
      jest.setSystemTime(new Date('2026-09-13T06:00:00Z'));
      const seasonSpy = jest
        .spyOn(utils.seasonUtils, 'isCurrentSeason')
        .mockResolvedValue(true);
      const playoffsSpy = jest
        .spyOn(utils.seasonUtils, 'isPlayoffsPeriod')
        .mockResolvedValue(false);

      await service.refreshLeaguesOneByOne();
      await service.refreshLeaguesOneByOne();
      await service.refreshLeaguesOneByOne();

      expect(mockGameService.getLeagueGames).toHaveBeenCalledTimes(3);
      expect(mockGameService.getLeagueGames).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ league: League.NHL, skipCascade: false }),
      );
      expect(mockGameService.getLeagueGames).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ league: League.NFL, skipCascade: false }),
      );
      expect(mockGameService.getLeagueGames).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ league: League.NBA, skipCascade: false }),
      );

      seasonSpy.mockRestore();
      playoffsSpy.mockRestore();
    });

    it('skips recently-refreshed leagues without fetching (slot still consumed)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T06:00:00Z'));
      // needRefresh governs the rotation (1/3/7-day freshness): NHL was
      // refreshed recently → skipped; NFL is stale → fetched.
      const needRefreshSpy = jest
        .spyOn(utils.seasonUtils, 'needRefresh')
        .mockImplementation(async (league) => league === League.NFL);

      await service.refreshLeaguesOneByOne(); // NHL → fresh → skipped
      expect(mockGameService.getLeagueGames).not.toHaveBeenCalled();

      await service.refreshLeaguesOneByOne(); // NFL → stale → fetched
      expect(mockGameService.getLeagueGames).toHaveBeenCalledTimes(1);
      expect(mockGameService.getLeagueGames).toHaveBeenCalledWith(
        expect.objectContaining({ league: League.NFL, skipCascade: false }),
      );

      needRefreshSpy.mockRestore();
    });

    it('does not claim the manual-refresh lock, so it cannot block an oldies recovery', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T06:00:00Z'));
      const seasonSpy = jest
        .spyOn(utils.seasonUtils, 'isCurrentSeason')
        .mockResolvedValue(true);
      const playoffsSpy = jest
        .spyOn(utils.seasonUtils, 'isPlayoffsPeriod')
        .mockResolvedValue(false);

      await service.refreshLeaguesOneByOne();

      // The rotation is an automatic refresh: marking its league as
      // "manual refresh in progress" made every remaining oldies step bail out
      // in a fraction of a second while reporting a successful completion.
      const args = mockGameService.getLeagueGames.mock.calls[0][0];
      expect(args.skipCascade).toBe(false);

      seasonSpy.mockRestore();
      playoffsSpy.mockRestore();
    });

    it('stops once the list is complete until the next day', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T06:00:00Z'));
      const seasonSpy = jest
        .spyOn(utils.seasonUtils, 'isCurrentSeason')
        .mockResolvedValue(true);
      const playoffsSpy = jest
        .spyOn(utils.seasonUtils, 'isPlayoffsPeriod')
        .mockResolvedValue(false);
      const total = Object.values(League).filter(
        (league) => !LOGO_ONLY_LEAGUES.has(league),
      ).length;

      for (let i = 0; i < total; i++) {
        await service.refreshLeaguesOneByOne();
      }
      expect(mockGameService.getLeagueGames).toHaveBeenCalledTimes(total);
      for (const call of mockGameService.getLeagueGames.mock.calls) {
        expect(LOGO_ONLY_LEAGUES.has(call[0].league)).toBe(false);
      }

      // Same day, during the 4 AM-11 AM NY suspension → idle
      jest.setSystemTime(new Date('2026-09-13T14:00:00Z'));
      await service.refreshLeaguesOneByOne();
      expect(mockGameService.getLeagueGames).toHaveBeenCalledTimes(total);

      // Next day, outside the suspension → new cycle from the top
      jest.setSystemTime(new Date('2026-09-14T06:00:00Z'));
      await service.refreshLeaguesOneByOne();
      expect(mockGameService.getLeagueGames).toHaveBeenCalledTimes(total + 1);
      expect(mockGameService.getLeagueGames).toHaveBeenLastCalledWith(
        expect.objectContaining({ league: League.NHL, skipCascade: false }),
      );

      seasonSpy.mockRestore();
      playoffsSpy.mockRestore();
    });

    it('postpones a tick while the score recovery cycle runs (slot not consumed)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T06:00:00Z'));
      const seasonSpy = jest
        .spyOn(utils.seasonUtils, 'isCurrentSeason')
        .mockResolvedValue(true);
      const playoffsSpy = jest
        .spyOn(utils.seasonUtils, 'isPlayoffsPeriod')
        .mockResolvedValue(false);
      mockGameService.isScoreRecoveryRunning = true;

      await service.refreshLeaguesOneByOne();
      expect(mockGameService.getLeagueGames).not.toHaveBeenCalled();

      mockGameService.isScoreRecoveryRunning = false;
      await service.refreshLeaguesOneByOne();
      expect(mockGameService.getLeagueGames).toHaveBeenCalledWith(
        expect.objectContaining({ league: League.NHL, skipCascade: false }),
      );

      seasonSpy.mockRestore();
      playoffsSpy.mockRestore();
    });

    it('skips the fast crons while the rotation is running (no overlap)', async () => {
      jest.useFakeTimers();
      // 05:00Z = 00:00 America/New_York (EST) — inside active score window
      jest.setSystemTime(new Date('2026-12-29T05:00:00Z'));
      (service as any).isRotatingLeagueInProgress = true;

      await service.fetchAndApplyScores();
      expect(mockGameService.fetchGamesScores).not.toHaveBeenCalled();
      expect((service as any).isScoreRefreshPending).toBe(true);

      await service.checkLeagueGamesAvailability();
      expect(mockGameService.getLeagueGames).not.toHaveBeenCalled();

      (service as any).isRotatingLeagueInProgress = false;
    });

    it('runs a queued score refresh right after the current rotating league finishes', async () => {
      jest.useFakeTimers();
      // 05:00Z = 00:00 America/New_York (EST) — inside active score & rotation window
      jest.setSystemTime(new Date('2026-12-29T05:00:00Z'));
      const needRefreshSpy = jest
        .spyOn(utils.seasonUtils, 'needRefresh')
        .mockResolvedValue(true);

      mockGameService.getLeagueGames.mockImplementationOnce(async () => {
        // Simulate a score tick arriving mid-rotation
        await service.fetchAndApplyScores();
      });

      await service.refreshLeaguesOneByOne();

      expect(mockGameService.getLeagueGames).toHaveBeenCalledTimes(1);
      expect(mockGameService.fetchGamesScores).toHaveBeenCalledTimes(1);
      expect((service as any).isScoreRefreshPending).toBe(false);

      needRefreshSpy.mockRestore();
    });

    it('yields the next rotation tick to a pending score refresh without consuming a slot', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-12-29T05:00:00Z'));
      (service as any).isScoreRefreshPending = true;

      await service.refreshLeaguesOneByOne();

      expect(mockGameService.fetchGamesScores).toHaveBeenCalledTimes(1);
      expect(mockGameService.getLeagueGames).not.toHaveBeenCalled();
      expect((service as any).rotatingLeagueCursor).toBe(0);
      expect((service as any).isScoreRefreshPending).toBe(false);
    });

    it('does not queue a score refresh outside the active NY window', async () => {
      jest.useFakeTimers();
      // 12:00Z = 07:00 America/New_York (EST) — outside active score window
      jest.setSystemTime(new Date('2026-12-29T12:00:00Z'));
      (service as any).isRotatingLeagueInProgress = true;
      (service as any).isScoreRefreshPending = true;

      await service.fetchAndApplyScores();

      expect(mockGameService.fetchGamesScores).not.toHaveBeenCalled();
      expect((service as any).isScoreRefreshPending).toBe(false);
    });
  });

  describe('purgeStaleTeams (weekly stale-teams purge)', () => {
    it('refreshes teams first then purges and logs the result', async () => {
      const consoleSpy = jest.spyOn(console, 'info').mockImplementation();
      mockTeamService.getTeams = jest.fn().mockResolvedValue([]);
      mockGameService.purgeStaleTeamsWithoutGames = jest
        .fn()
        .mockResolvedValue({
          action: 'purged',
          candidates: 2,
          deletedCount: 1,
          deletedIds: ['NHL-TOR'],
        });

      await service.purgeStaleTeams();

      expect(mockTeamService.getTeams).toHaveBeenCalled();
      expect(mockGameService.purgeStaleTeamsWithoutGames).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith(
        '[Cron] Purged 1 stale team(s): NHL-TOR',
      );
      consoleSpy.mockRestore();
    });

    it('logs when there is nothing to purge', async () => {
      const consoleSpy = jest.spyOn(console, 'info').mockImplementation();
      mockTeamService.getTeams = jest.fn().mockResolvedValue([]);
      mockGameService.purgeStaleTeamsWithoutGames = jest
        .fn()
        .mockResolvedValue({
          action: 'none',
          candidates: 0,
          deletedCount: 0,
          deletedIds: [],
        });

      await service.purgeStaleTeams();

      expect(consoleSpy).toHaveBeenCalledWith(
        '[Cron] No stale teams to purge (0 candidate(s)).',
      );
      consoleSpy.mockRestore();
    });

    it('handles errors gracefully', async () => {
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation();
      mockTeamService.getTeams = jest
        .fn()
        .mockRejectedValue(new Error('DB error'));

      await service.purgeStaleTeams();

      expect(consoleSpy).toHaveBeenCalledWith(
        '[Cron] Error running stale teams purge:',
        expect.any(Error),
      );
      consoleSpy.mockRestore();
    });

    it('runs the games retention cleanup before the team purge', async () => {
      jest.spyOn(console, 'info').mockImplementation();
      mockTeamService.getTeams = jest.fn().mockResolvedValue([]);
      mockGameService.removeDuplicatesAndOlds = jest
        .fn()
        .mockResolvedValue({ success: true });
      mockGameService.purgeStaleTeamsWithoutGames = jest
        .fn()
        .mockResolvedValue({
          action: 'none',
          candidates: 0,
          deletedCount: 0,
          deletedIds: [],
        });

      await service.purgeStaleTeams();

      expect(mockGameService.removeDuplicatesAndOlds).toHaveBeenCalledTimes(1);
      // Cleanup runs first: its mock must resolve before the team purge.
      const cleanupOrder =
        mockGameService.removeDuplicatesAndOlds.mock.invocationCallOrder[0];
      const purgeOrder =
        mockGameService.purgeStaleTeamsWithoutGames.mock.invocationCallOrder[0];
      expect(cleanupOrder).toBeLessThan(purgeOrder);
      expect(console.info).toHaveBeenCalledWith(
        '[Cron] Running weekly cleanup of duplicates and old games...',
      );
      (console.info as any).mockRestore();
    });

    it('still purges teams when the games cleanup fails (fail-soft)', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation();
      jest.spyOn(console, 'info').mockImplementation();
      mockTeamService.getTeams = jest.fn().mockResolvedValue([]);
      mockGameService.removeDuplicatesAndOlds = jest
        .fn()
        .mockRejectedValue(new Error('cleanup failed'));
      mockGameService.purgeStaleTeamsWithoutGames = jest
        .fn()
        .mockResolvedValue({
          action: 'none',
          candidates: 0,
          deletedCount: 0,
          deletedIds: [],
        });

      await service.purgeStaleTeams();

      expect(mockGameService.removeDuplicatesAndOlds).toHaveBeenCalled();
      // The team purge still runs despite the cleanup failure.
      expect(mockGameService.purgeStaleTeamsWithoutGames).toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        '[Cron] Error running weekly games cleanup:',
        'cleanup failed',
      );
      errorSpy.mockRestore();
      (console.info as any).mockRestore();
    });
  });

  describe('cron schedules metadata', () => {
    const getCronOptions = (methodName: keyof CronService) =>
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        CronService.prototype[methodName] as object,
      );

    it.each<[keyof CronService, string, string | undefined]>([
      ['updateTeams', '32 10 1 * *', undefined],
      ['updateAllGames', '11 11 1 * *', undefined],
      ['pruneRefreshTimestamps', '6 9 * * *', 'UTC'],
      ['refreshLeaguesOneByOne', '*/3 * * * *', undefined],
      ['fetchAndApplyScores', '2-59/10 * * * *', undefined],
      ['getOldGames', '0 12 * * *', undefined],
      ['checkLeagueGamesAvailability', '7-59/12 * * * *', undefined],
      ['refreshTeamRecordsMorning', '0 3 * * *', 'America/Los_Angeles'],
      ['refreshTeamRecordsAfternoon', '0 9 * * *', 'America/Los_Angeles'],
      ['finalizeFinishedSeasonRecords', '0 5 1,16 * *', 'UTC'],
      ['purgeStaleTeams', '11 4 * * 0', 'UTC'],
      ['monitorDiskCapacity', '0 */1 * * *', undefined],
    ])(
      '%s uses cronTime %s with timeZone %s',
      (methodName, expectedCronTime, expectedTimeZone) => {
        const options = getCronOptions(methodName);
        expect(options).toBeDefined();
        expect(options.cronTime).toBe(expectedCronTime);
        expect(options.timeZone).toBe(expectedTimeZone);
      },
    );
  });
});
