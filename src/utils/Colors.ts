import { ColorsTeamEnum } from './ColorsTeam';
import { CollegeLeague } from './enum';

export interface TeamColors {
  color: string;
  backgroundColor: string;
}

// Placeholder used whenever a team's real colors could not be retrieved.
export const DEFAULT_TEAM_COLORS: TeamColors = {
  color: '#ffffff',
  backgroundColor: '#000000',
};

// Leagues whose teams represent universities. A university keeps the same
// colors across sports, so a missing/placeholder entry can be borrowed from
// another one of these leagues (e.g. NCAAB-X -> NCAAF-X / NCAAMH-X ...).
export const COLLEGE_LEAGUES: string[] = Object.values(CollegeLeague);

const normalizeHex = (hex: string = '') => hex.trim().toLowerCase();

export const isDefaultTeamColors = (
  colors?: Partial<TeamColors> | null,
): boolean =>
  !!colors &&
  normalizeHex(colors.color) === DEFAULT_TEAM_COLORS.color &&
  normalizeHex(colors.backgroundColor) === DEFAULT_TEAM_COLORS.backgroundColor;

/**
 * Safeguard: a pair where `color` is identical to `backgroundColor` (or the
 * `#NULL` artifact) is unusable for display. Such entries are treated as
 * "unknown" everywhere, exactly like the default placeholder.
 */
export const isDegenerateTeamColors = (
  colors?: Partial<TeamColors> | null,
): boolean => {
  if (!colors) return false;
  const color = normalizeHex(colors.color);
  const backgroundColor = normalizeHex(colors.backgroundColor);
  if (!color || !backgroundColor) return false;
  if (color === '#null' || backgroundColor === '#null') return true;
  return color === backgroundColor;
};

export const Colors: Record<string, TeamColors> = {
  default: DEFAULT_TEAM_COLORS,
  ...ColorsTeamEnum,
};

/** Returns the luminance (0-1) of a hex color for lightness detection. */
export const getLuminance = (hex: string) => {
  const normalized = normalizeHex(hex);
  const r = parseInt(normalized.slice(1, 3), 16) / 255;
  const g = parseInt(normalized.slice(3, 5), 16) / 255;
  const b = parseInt(normalized.slice(5, 7), 16) / 255;
  return 0.299 * r + 0.587 * g + 0.114 * b;
};

/** Returns a contrast-background entry for a given foreground color.
 *  If the color is light (#FFFFFF-like), background is #000000.
 *  If the color is dark, background is #ffffff.
 *  Also returns the original color so the result is a valid TeamColors.
 */
export const getContrastingBackground = (color: string): TeamColors => {
  const isLight = getLuminance(color) > 0.5;
  return { color, backgroundColor: isLight ? '#000000' : '#ffffff' };
};

/**
 * Tries to find a non-degenerate TeamColors entry from ColorsTeamEnum
 * whose `backgroundColor` differs from the given `color`.
 * Falls back to a contrast-background entry when no such entry exists.
 */
export const getAlternativeTeamColors = (color: string): TeamColors => {
  const normalized = normalizeHex(color);
  // Search every entry in ColorsTeamEnum for one where backgroundColor !== color
  for (const entry of Object.values(ColorsTeamEnum)) {
    if (normalizeHex(entry.backgroundColor) !== normalized) {
      return entry;
    }
  }
  // No entry with a different background → use contrast fallback
  return getContrastingBackground(color);
};

/**
 * Resolves the colors of a team from its `uniqueId` (`{LEAGUE}-{ABBREV}`).
 *
 * - Known, non-placeholder entry => returned as-is.
 * - University (college) league with a placeholder/missing entry => the same
 *   university abbreviation is looked up in the other college leagues and the
 *   first real entry wins.
 * - Anything else (non-college leagues included) => `Colors.default`.
 */
export const getTeamColors = (uniqueId: string): TeamColors => {
  const isUsable = (colors?: Partial<TeamColors> | null): boolean =>
    !!colors && !isDefaultTeamColors(colors) && !isDegenerateTeamColors(colors);

  const directColors = uniqueId ? Colors[uniqueId] : undefined;
  if (isUsable(directColors)) {
    return directColors;
  }

  const league = COLLEGE_LEAGUES.find((candidate) =>
    uniqueId?.startsWith(`${candidate}-`),
  );

  if (league) {
    const abbrev = uniqueId.slice(league.length + 1);
    for (const otherLeague of COLLEGE_LEAGUES) {
      if (otherLeague === league) continue;
      const crossLeagueColors = Colors[`${otherLeague}-${abbrev}`];
      if (isUsable(crossLeagueColors)) {
        return crossLeagueColors;
      }
    }
  }

  // Safeguard: never return a degenerate (color === background) entry.
  return isUsable(directColors) ? directColors! : DEFAULT_TEAM_COLORS;
};
