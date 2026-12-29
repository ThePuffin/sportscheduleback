import { League } from './enum';

export const randomNumber = (max) => {
  return Math.floor(Math.random() * (max - 0 + 1) + 0);
};

export const capitalize = (str = '') => {
  if (str?.length === 0) return str;
  return str.replace(
    /(^\w|\s\w)(\S*)/g,
    (_, m1, m2) => m1.toUpperCase() + m2.toLowerCase(),
  );
};

export const getLuminance = (hex: string) => {
  const c = hex.replace(/#/g, '');
  const rgb = Number.parseInt(c, 16);
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  if (Number.isNaN(rgb)) return NaN;
  const b = (rgb >> 0) & 0xff;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const leagueConfigs = {
  [League.NHL]: {
    sport: 'hockey',
    league: 'nhl',
    startSeason: '10',
    endSeason: '04',
    endPlayoffs: '06',
  },
  [League.MLB]: {
    sport: 'baseball',
    league: 'mlb',
    startSeason: '03',
    endSeason: '09',
    endPlayoffs: '11',
  },
  [League.NBA]: {
    sport: 'basketball',
    league: 'nba',
    startSeason: '10',
    endSeason: '04',
    endPlayoffs: '06',
  },
  [League.WNBA]: {
    sport: 'basketball',
    league: 'wnba',
    startSeason: '05',
    endSeason: '09',
    endPlayoffs: '10',
  },
  [League.NFL]: {
    sport: 'football',
    league: 'nfl',
    startSeason: '09',
    endSeason: '01',
    endPlayoffs: '02',
  },
  [League.MLS]: {
    sport: 'soccer',
    league: 'usa.1',
    startSeason: '02',
    endSeason: '10',
    endPlayoffs: '12',
  },
  [League.PWHL]: {
    sport: 'hockey',
    league: 'pwhl',
    startSeason: '11',
    endSeason: '04',
    endPlayoffs: '06',
  },
  [League.NCAAF]: {
    sport: 'football',
    league: 'college-football',
    startSeason: '08',
    endSeason: '12',
    endPlayoffs: '01',
  },
  [League.NCAAB]: {
    sport: 'basketball',
    league: 'mens-college-basketball',
    startSeason: '11',
    endSeason: '03',
    endPlayoffs: '04',
  },
  [League.WNCAAB]: {
    sport: 'basketball',
    league: 'womens-college-basketball',
    startSeason: '11',
    endSeason: '03',
    endPlayoffs: '04',
  },
  [League.NCCABB]: {
    sport: 'baseball',
    league: 'college-baseball',
    startSeason: '02',
    endSeason: '05',
    endPlayoffs: '06',
  },
  [League.NCAAMH]: {
    sport: 'hockey',
    league: 'mens-college-hockey',
    startSeason: '10',
    endSeason: '03',
    endPlayoffs: '04',
  },
  [League.NCAAWH]: {
    sport: 'hockey',
    league: 'womens-college-hockey',
    startSeason: '09',
    endSeason: '02',
    endPlayoffs: '03',
  },
  [League.NWSL]: {
    sport: 'soccer',
    league: 'usa.nwsl',
    startSeason: '03',
    endSeason: '10',
    endPlayoffs: '11',
  },
};

interface LeagueDates {
  regularSeason?: { start: Date; end: Date };
  postSeason?: { start: Date; end: Date };
  lastFetched: number;
}

const leagueDatesCache = new Map<string, LeagueDates>();
const pendingLeagueDatesRequests = new Map<
  string,
  Promise<LeagueDates | null>
>();

const fetchLeagueDates = async (leagueName: string) => {
  const cached = leagueDatesCache.get(leagueName);
  const REFRESH_INTERVAL = 10 * 24 * 60 * 60 * 1000; // 10 days

  if (cached && Date.now() - cached.lastFetched < REFRESH_INTERVAL) {
    return cached;
  }

  if (pendingLeagueDatesRequests.has(leagueName))
    return pendingLeagueDatesRequests.get(leagueName);

  const requestPromise = (async () => {
    const config = getLeagueConfig(leagueName);
    if (!config || config.league === 'pwhl' || config.sport === 'none')
      return null;

    try {
      const url = `https://site.api.espn.com/apis/site/v2/sports/${config.sport}/${config.league}/scoreboard`;
      const response = await fetch(url);
      const data = await response.json();
      const calendar = data?.leagues?.[0]?.calendar;

      if (!calendar || !Array.isArray(calendar)) return null;

      const result: LeagueDates = { lastFetched: Date.now() };
      calendar.forEach((entry: any) => {
        if (entry.value === '2') {
          result.regularSeason = {
            start: new Date(entry.startDate),
            end: new Date(entry.endDate),
          };
        } else if (entry.value === '3') {
          result.postSeason = {
            start: new Date(entry.startDate),
            end: new Date(entry.endDate),
          };
        }
      });

      leagueDatesCache.set(leagueName, result);
      console.info(
        `[fetchLeagueDates] Fetched and cached dates for ${leagueName}`,
        JSON.stringify(result),
      );
      return result;
    } catch (err) {
      console.error(
        `[fetchLeagueDates] Error fetching dates for ${leagueName}:`,
        err,
      );
      return null;
    } finally {
      pendingLeagueDatesRequests.delete(leagueName);
    }
  })();

  pendingLeagueDatesRequests.set(leagueName, requestPromise);
  return requestPromise;
};
export const getCachedLeagueDates = (leagueName: string) =>
  leagueDatesCache.get(leagueName);

export const getLeagueConfig = (leagueName: string) => {
  if (
    leagueName === League['OLYMPICS-MEN'] ||
    leagueName === League['OLYMPICS-WOMEN']
  ) {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth(); // 0-indexed: 0 = Jan, 1 = Feb...

    const isWomen = leagueName === League['OLYMPICS-WOMEN'];

    // --- Winter Olympics (Hockey) : 2026, 2030, 2034 ---
    // Calculation: 2026 % 4 = 2
    if (year % 4 === 2) {
      // The Winter Olympics last approximately 3 weeks in February (Month index 1)
      if (month <= 2) {
        // Active from January to March to cover preparation + tournament
        return {
          sport: 'hockey',
          league: isWomen
            ? 'olympics-womens-ice-hockey'
            : 'olympics-mens-ice-hockey',
          startSeason: '01',
          endSeason: '02',
          endPlayoffs: '03',
        };
      }
    }

    // --- Summer Olympics (Basket) : 2024, 2028, 2032 ---
    // Calculation: 2028 % 4 = 0
    if (year % 4 === 0) {
      // The Summer Olympics take place in July/August (Month index 6 and 7)
      if (month >= 4 && month <= 8) {
        // Active from May to September
        return {
          sport: 'basketball',
          league: isWomen
            ? 'womens-olympics-basketball'
            : 'mens-olympics-basketball',
          startSeason: '05',
          endSeason: '07',
          endPlayoffs: '09',
        };
      }
    }

    // Off-season or year without Olympics
    return {
      sport: 'none',
      league: 'olympics',
      startSeason: '99',
      endSeason: '99',
      endPlayoffs: '99',
    };
  }

  return leagueConfigs[leagueName];
};
export const isInThePeriod = (start: string, end: string) => {
  const today = new Date();
  const year = today.getFullYear();
  const month = today.getMonth();

  const startMonth = Number.parseInt(start, 10) - 1;
  const endMonth = Number.parseInt(end, 10) - 1;

  if (startMonth <= endMonth) {
    // Season is within the same calendar year (e.g., March to September)
    const startSeason = new Date(year, startMonth, 1);
    const endSeason = new Date(year, endMonth + 1, 0); // Last day of end month
    return today >= startSeason && today <= endSeason;
  } else {
    // Season spans across two calendar years (e.g., October to April)
    const seasonStartYear = month >= startMonth ? year : year - 1;
    const startSeason = new Date(seasonStartYear, startMonth, 1);
    const endSeason = new Date(seasonStartYear + 1, endMonth + 1, 0); // Last day of end month in next year
    return today >= startSeason && today <= endSeason;
  }
};

export const isCurrentSeason = async (leagueName: string, date?: Date) => {
  const dates = await fetchLeagueDates(leagueName);
  if (dates?.regularSeason) {
    const dateToCheck = date ? new Date(date) : new Date();
    return (
      dateToCheck >= dates.regularSeason.start &&
      dateToCheck <= dates.regularSeason.end
    );
  }

  const config = getLeagueConfig(leagueName);
  if (!config) {
    return true;
  }
  const { startSeason, endSeason } = config;
  return isInThePeriod(startSeason, endSeason);
};

/**
 * Returns the years that cover the current season for a league.
 * For seasons spanning two years (e.g., NHL Oct-Apr), returns both years.
 * For single-year seasons (e.g., MLB Mar-Sep), returns only the current year.
 */
export const getCurrentSeasonYears = (leagueName: string): number[] => {
  const config = getLeagueConfig(leagueName);
  if (!config) {
    return [new Date().getFullYear()];
  }

  const { startSeason, endSeason } = config;
  const currentYear = new Date().getFullYear();
  const currentMonth = new Date().getMonth() + 1; // 1-12

  const startMonth = Number.parseInt(startSeason, 10);
  const endMonth = Number.parseInt(endSeason, 10);

  // Season spans two calendar years (e.g., Oct-Apr, Nov-Mar)
  if (startMonth > endMonth) {
    // If we're in the first part of the season (e.g., Oct-Dec), return [currentYear, currentYear + 1]
    // If we're in the second part (e.g., Jan-Apr), return [currentYear - 1, currentYear]
    if (currentMonth >= startMonth) {
      return [currentYear, currentYear + 1];
    } else if (currentMonth <= endMonth) {
      return [currentYear - 1, currentYear];
    }
  }

  // Season within the same calendar year (e.g., Mar-Sep, May-Sep)
  return [currentYear];
};

export const doesDateRangeOverlapLeaguePeriod = async (
  leagueName: string,
  startDate?: Date | string,
  endDate?: Date | string,
) => {
  const start = startDate ? new Date(startDate) : new Date();
  const end = endDate ? new Date(endDate) : new Date();

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return false;
  }

  const rangeStart = new Date(start);
  const rangeEnd = new Date(end);
  if (rangeEnd < rangeStart) {
    rangeEnd.setTime(rangeStart.getTime());
  }

  const cursor = new Date(rangeStart);
  while (cursor <= rangeEnd) {
    const isSeason = await seasonUtils.isCurrentSeason(leagueName, cursor);
    const isPlayoffs = await seasonUtils.isPlayoffsPeriod(leagueName, cursor);
    if (isSeason || isPlayoffs) {
      return true;
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  return false;
};

export const isPlayoffsPeriod = async (leagueName: string, date?: Date) => {
  const dates = await fetchLeagueDates(leagueName);
  if (dates?.postSeason) {
    const dateToCheck = date ? new Date(date) : new Date();
    return (
      dateToCheck >= dates.postSeason.start &&
      dateToCheck <= dates.postSeason.end
    );
  }

  const config = getLeagueConfig(leagueName);
  if (!config) {
    return false;
  }
  const { endPlayoffs, endSeason } = config;
  return isInThePeriod(endSeason, endPlayoffs);
};

const numberOfDaysToRefresh = async (leagueName: string) => {
  if (await seasonUtils.isPlayoffsPeriod(leagueName)) return 1;
  if (await seasonUtils.isCurrentSeason(leagueName)) return 3;
  return 7;
};

export const needRefresh = async (leagueName: string, games) => {
  const daysToRefresh = await numberOfDaysToRefresh(leagueName);

  const keys = Object.keys(games);
  if (keys.length === 0) return true;
  const firstkey = keys[0];
  const firstGame = games[firstkey]?.[0];
  if (!firstGame || !firstGame.updateDate) return true;
  const now = new Date();
  const lastRefresh = new Date(firstGame.updateDate || '2025-01-01');

  const diffDays = Math.round(
    (now.getTime() - lastRefresh.getTime()) / (1000 * 60 * 60 * 24),
  );

  return diffDays >= daysToRefresh;
};

export const seasonUtils = {
  isCurrentSeason,
  isPlayoffsPeriod,
  needRefresh,
};
