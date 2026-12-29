import { League } from './enum';
import {
  capitalize,
  doesDateRangeOverlapLeaguePeriod,
  getLeagueConfig,
  getLuminance,
  isInThePeriod,
  needRefresh,
  randomNumber,
} from './utils'; // Adapt path
import * as utilsModule from './utils';

describe('Utility Functions', () => {
  describe('randomNumber', () => {
    it('should return a number between 0 and max', () => {
      const max = 10;
      const result = randomNumber(max);
      expect(result).toBeGreaterThanOrEqual(0);
      expect(result).toBeLessThanOrEqual(max);
    });
  });

  describe('capitalize', () => {
    it('should capitalize the first letter of each word and lowercase the rest', () => {
      expect(capitalize('hello world')).toBe('Hello World');
      expect(capitalize('MAJOR LEAGUE SOCCER')).toBe('Major League Soccer');
      expect(capitalize('nba')).toBe('Nba');
    });

    it('should handle empty strings or undefined', () => {
      expect(capitalize('')).toBe('');
      expect(capitalize(undefined as any)).toBe('');
    });
  });

  describe('getLuminance', () => {
    it('should calculate luminance correctly for hex colors', () => {
      // White: (0.2126 * 255) + (0.7152 * 255) + (0.0722 * 255) = 255
      expect(getLuminance('#FFFFFF')).toBeCloseTo(255);
      // Black: 0
      expect(getLuminance('#000000')).toBe(0);
      // A specific gray
      expect(getLuminance('#808080')).toBeGreaterThan(0);
    });

    it('should handle invalid hex codes gracefully', () => {
      expect(getLuminance('invalid-hex')).toBeNaN();
    });
  });

  describe('Logic Season & Refresh (getLeagueConfig / isInThePeriod)', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should return true for needRefresh if games object is empty', async () => {
      expect(await needRefresh(League.NHL, {})).toBe(true);
    });

    it('should return true for needRefresh if games bucket array is empty', async () => {
      expect(await needRefresh(League.NHL, { data: [] })).toBe(true);
    });

    it('should return false for needRefresh if updateDate is recent', async () => {
      jest.setSystemTime(new Date('2024-01-05'));
      const mockGames = {
        '2024-01-05': [{ updateDate: '2024-01-04' }],
      };
      expect(await needRefresh(League.NHL, mockGames)).toBe(false);
    });

    it('should handle missing updateDate gracefully', async () => {
      jest.setSystemTime(new Date('2024-01-05'));
      const mockGames = { '2024-01-05': [{}] };

      expect(await needRefresh(League.NHL, mockGames)).toBe(true);
    });

    it('should return 3 days refresh during NHL regular season (Oct to April)', async () => {
      // Simulate November 15, 2025
      jest.setSystemTime(new Date('2025-11-15'));

      const mockGames = {
        '2025-11-15': [{ updateDate: '2025-11-13' }], // 2 days difference
      };

      // In NHL regular season, refresh = 3 days.
      // 2 days < 3 days => false
      expect(await needRefresh(League.NHL, mockGames)).toBe(false);

      // 4 days difference => true
      const oldGames = {
        '2025-11-15': [{ updateDate: '2025-11-10' }],
      };
      expect(await needRefresh(League.NHL, oldGames)).toBe(true);
    });

    it('should return 1 day refresh during Playoffs (MLS example)', async () => {
      // MLS EndSeason: 10, EndPlayoffs: 12. Simulating November 15.
      jest.setSystemTime(new Date('2025-11-15'));

      const mockGames = {
        '2025-11-15': [{ updateDate: '2025-11-14' }], // ~1.5 day difference
      };

      // In playoffs, refresh = 1 day.
      expect(await needRefresh(League.MLS, mockGames)).toBe(true);
    });

    it('should handle Olympic years correctly (Winter 2026)', async () => {
      // February 2026 (Year % 4 === 2)
      jest.setSystemTime(new Date('2026-02-10'));

      const mockGames = {
        '2026-02-10': [{ updateDate: '2026-02-07' }],
      };

      // Olympic season, expected refresh at 3 days.
      // 3 day difference => true
      expect(await needRefresh(League['OLYMPICS-MEN'], mockGames)).toBe(true);
    });

    describe('doesDateRangeOverlapLeaguePeriod', () => {
      it('should return true when the range overlaps the regular season', async () => {
        jest
          .spyOn(utilsModule.seasonUtils, 'isCurrentSeason')
          .mockResolvedValue(true);
        jest
          .spyOn(utilsModule.seasonUtils, 'isPlayoffsPeriod')
          .mockResolvedValue(false);

        await expect(
          doesDateRangeOverlapLeaguePeriod(
            League.NHL,
            '2025-11-10',
            '2025-11-12',
          ),
        ).resolves.toBe(true);
      });

      it('should return true when the range overlaps the playoffs', async () => {
        jest
          .spyOn(utilsModule.seasonUtils, 'isCurrentSeason')
          .mockResolvedValue(false);
        jest
          .spyOn(utilsModule.seasonUtils, 'isPlayoffsPeriod')
          .mockResolvedValue(true);

        await expect(
          doesDateRangeOverlapLeaguePeriod(
            League.NHL,
            '2025-05-10',
            '2025-05-12',
          ),
        ).resolves.toBe(true);
      });

      it('should return false when the range overlaps neither season nor playoffs', async () => {
        jest
          .spyOn(utilsModule.seasonUtils, 'isCurrentSeason')
          .mockResolvedValue(false);
        jest
          .spyOn(utilsModule.seasonUtils, 'isPlayoffsPeriod')
          .mockResolvedValue(false);

        await expect(
          doesDateRangeOverlapLeaguePeriod(
            League.NHL,
            '2025-07-10',
            '2025-07-12',
          ),
        ).resolves.toBe(false);
      });
    });

    describe('getLeagueConfig', () => {
      it('should return the correct league config for OLYMPICS-MEN during Winter Olympics', () => {
        jest.setSystemTime(new Date('2026-02-15'));
        const config = getLeagueConfig(League['OLYMPICS-MEN']);
        expect(config.sport).toBe('hockey');
        expect(config.league).toBe('olympics-mens-ice-hockey');
      });

      it('should return the correct league config for OLYMPICS-WOMEN during Summer Olympics', () => {
        jest.setSystemTime(new Date('2028-07-01')); // July 2028, Summer Olympics
        const config = getLeagueConfig('OLYMPICS-WOMEN');
        expect(config.sport).toBe('basketball');
        expect(config.league).toBe('womens-olympics-basketball');
      });

      it("should return the default config for Olympics when it's not Olympics year", () => {
        jest.setSystemTime(new Date('2027-06-01'));
        const config = getLeagueConfig(League['OLYMPICS-MEN']);
        expect(config.startSeason).toBe('99');
        expect(config.endSeason).toBe('99');
        expect(config.endPlayoffs).toBe('99');
      });

      it('should handle the edge case of month boundaries for Winter Olympics', () => {
        jest.setSystemTime(new Date('2026-03-31'));
        const config = getLeagueConfig('OLYMPICS-MEN');
        expect(config.sport).toBe('hockey');

        jest.setSystemTime(new Date('2026-04-01'));
        const config2 = getLeagueConfig(League['OLYMPICS-MEN']);
        expect(config2.startSeason).toBe('99');
      });

      it('should handle summer olympics at the start and end of the period', () => {
        jest.setSystemTime(new Date('2028-05-01'));
        const summerConfig = getLeagueConfig('OLYMPICS-WOMEN');
        expect(summerConfig.sport).toBe('basketball');

        jest.setSystemTime(new Date('2028-09-30'));
        const config2 = getLeagueConfig('OLYMPICS-WOMEN');
        expect(config2.sport).toBe('basketball');

        jest.setSystemTime(new Date('2028-04-30'));
        const config3 = getLeagueConfig(League['OLYMPICS-WOMEN']);
        expect(config3.startSeason).toBe('99');

        jest.setSystemTime(new Date('2028-10-01'));
        const config4 = getLeagueConfig(League['OLYMPICS-WOMEN']);
        expect(config4.startSeason).toBe('99');
      });

      it('should handle winter olympics at the start and end of the period', () => {
        jest.setSystemTime(new Date('2026-01-01'));
        const config = getLeagueConfig('OLYMPICS-MEN');
        expect(config.sport).toBe('hockey');
      });

      it('returns ESPN scoreboard slugs that are valid (no 400) for every Olympic combination', () => {
        // Regression: the Winter branch used `hockey` + `olympics.men` and the
        // Summer branch used the typo `basket` + `olympics.men`, both of which
        // ESPN answers with 400 Bad Request. The valid slugs are the same ones
        // used by `leagueConfigs` in espnAllData.ts.
        const cases: Array<[Date, 'OLYMPICS-MEN' | 'OLYMPICS-WOMEN']> = [
          [new Date('2026-02-15'), 'OLYMPICS-MEN'], // Winter, men
          [new Date('2026-02-15'), 'OLYMPICS-WOMEN'], // Winter, women
          [new Date('2028-07-01'), 'OLYMPICS-MEN'], // Summer, men
          [new Date('2028-07-01'), 'OLYMPICS-WOMEN'], // Summer, women
        ];

        for (const [date, league] of cases) {
          jest.setSystemTime(date);
          const config = getLeagueConfig(league);
          const url = `https://site.api.espn.com/apis/site/v2/sports/${config.sport}/${config.league}/scoreboard`;
          expect(url).toMatch(
            /\/sports\/(hockey\/olympics-(mens|womens)-ice-hockey|basketball\/(mens|womens)-olympics-basketball)\/scoreboard$/,
          );
          // The old, broken spellings must never come back.
          expect(config.sport).not.toBe('basket');
          expect(config.league).not.toMatch(/^olympics\.(men|women)$/);
        }
      });
    });

    it('should return off-season refresh (7 days) when no Olympics are active', async () => {
      // June 2025 (No Olympics)
      jest.setSystemTime(new Date('2025-06-10'));

      const mockGames = {
        '2025-06-10': [{ updateDate: '2025-06-05' }], // 5 days difference
      };

      // Off-season = 7 days. 5 < 7 => false
      expect(await needRefresh(League['OLYMPICS-MEN'], mockGames)).toBe(false);
    });

    describe('isInThePeriod', () => {
      it('should return true if the date is within the period', () => {
        jest.setSystemTime(new Date('2024-03-15'));
        expect(isInThePeriod('03', '05')).toBe(true);
      });

      it('should return false if the date is outside the period', () => {
        jest.setSystemTime(new Date('2024-01-15'));
        expect(isInThePeriod('03', '05')).toBe(false);
      });
    });

    it('isInThePeriod should handle year spanning seasons correctly', () => {
      jest.setSystemTime(new Date('2024-01-15'));
      expect(isInThePeriod('10', '04')).toBe(true); // Oct to April

      jest.setSystemTime(new Date('2024-11-15'));
      expect(isInThePeriod('10', '04')).toBe(true); // Oct to April

      jest.setSystemTime(new Date('2024-05-15'));
      expect(isInThePeriod('10', '04')).toBe(false);

      jest.setSystemTime(new Date('2024-09-15'));
      expect(isInThePeriod('10', '04')).toBe(false);
    });
  });
});
