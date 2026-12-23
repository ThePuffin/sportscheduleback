/**
 * Game status constants shared by the score cycle and the stale-game purge.
 *
 * A status is "terminal" when the game reached a decided state: it was played,
 * cancelled or postponed. Anything else (`SCHEDULED`, `IN_PROGRESS`, `DELAYED`,
 * a live period/clock, ...) means the result is still to be recovered.
 *
 * The exact spelling varies with the source and the era of the record:
 * - `GameService._resolveStatus()` writes the canonical uppercase values.
 * - The ESPN team-schedule path normalizes through `resolveScheduleGameStatus()`,
 *   which also emits `FINISHED` for `STATUS_FINAL_AET` / `STATUS_FINAL_PEN`.
 * - Legacy or third-party records may still carry differently cased or suffixed
 *   values (`"final"`, `"FINAL AET"`, `"Full Time"`), hence the regex check below.
 */

/** Canonical terminal statuses, used directly in Mongo `$nin` queries. */
export const TERMINAL_GAME_STATUSES = [
  'FINISHED',
  'FINAL',
  'CANCELLED',
  'POSTPONED',
];

/**
 * Whether `status` describes a decided game.
 *
 * Matches the canonical values plus their suffixed variants (`FINAL AET`,
 * `FINAL PEN`, `FULL TIME`) so a game that was fully played is never mistaken
 * for a stuck one, whatever the case or suffix used by its source.
 */
export const isTerminalGameStatus = (status?: string | null): boolean => {
  if (!status) return false;
  return /^\s*(FINISHED|FINAL\b|FULL[\s_-]?TIME|CANCELLED|CANCELED|POSTPONED)\b/i.test(
    status,
  );
};

/**
 * Unambiguous regulation period counts per league, used only as a fallback when
 * a provider marks a game finished with a numeric `period` and no explicit
 * ending suffix (`Final/OT`, `STATUS_FINAL_AET`, etc.).
 *
 * Leagues with mixed sports (Olympics) or variable stoppage/extra-time period
 * numbering (soccer) are intentionally omitted so they rely on the explicit
 * status string instead of guessing.
 */
const REGULATION_PERIODS_BY_LEAGUE: Record<string, number> = {
  NHL: 3,
  PWHL: 3,
  NCAAMH: 3,
  NCAAWH: 3,
  NBA: 4,
  WNBA: 4,
  WNCAAB: 4,
  NFL: 4,
  NCAAF: 4,
  NCAAB: 2,
  MLB: 9,
  NCCABB: 9,
};

const BASEBALL_LEAGUES = new Set(['MLB', 'NCCABB']);
const HOCKEY_LEAGUES = new Set(['NHL', 'PWHL', 'NCAAMH', 'NCAAWH']);

const isFinishedLikeStatus = (rawStatus: string): boolean => {
  const normalized = rawStatus.trim().toUpperCase();
  const withoutPrefix = normalized.startsWith('STATUS_')
    ? normalized.slice('STATUS_'.length)
    : normalized;
  return /^(FINISHED|FINAL|FULL[\s_-]?TIME|FT|ENDED)($|[\s/_(\-])/.test(
    withoutPrefix,
  );
};

const extractEndTypeFromStatusString = (
  rawStatus?: string | null,
  league?: string | null,
  allowUnprefixed = false,
): string | null => {
  if (!rawStatus) return null;
  const trimmed = rawStatus.trim();
  if (!trimmed) return null;
  if (!allowUnprefixed && !isFinishedLikeStatus(trimmed)) return null;

  const normalizedLeague = (league ?? '').toUpperCase();
  const upper = trimmed.toUpperCase();
  const candidate = upper.startsWith('STATUS_')
    ? upper.slice('STATUS_'.length)
    : upper;

  // Soccer / shootout / penalties
  if (/(^|[\s/_(\-])(PEN|PENALTIES|PK|PSO)([\s/_).\-]|$)/.test(candidate)) {
    return 'PEN';
  }
  if (/(^|[\s/_(\-])(AET|EXTRA[\s_-]?TIME)([\s/_).\-]|$)/.test(candidate)) {
    return 'AET';
  }
  // Hockey shootout
  if (/(^|[\s/_(\-])(SO|SHOOTOUT)([\s/_).\-]|$)/.test(candidate)) {
    return 'SO';
  }
  // Multi-overtime (e.g. "Final/2OT", "STATUS_FINAL_3OT")
  const multiOtMatch = candidate.match(
    /(^|[\s/_(\-])([2-9]\d*)[\s_-]?OT([\s/_).\-]|$)/,
  );
  if (multiOtMatch) {
    return `${multiOtMatch[2]}OT`;
  }
  // Single overtime ("Final/OT", "STATUS_FINAL_OT", "Final (OT)")
  if (/(^|[\s/_(\-])(OT|OVERTIME)([\s/_).\-]|$)/.test(candidate)) {
    return 'OT';
  }
  // Baseball extra innings ("Final/10", "Final/11", "Final-12")
  // Ignore <= 9 (regulation, 7-inning doubleheaders, rain-shortened games).
  const inningMatch = candidate.match(/\bFINAL\s*[/\-]\s*(\d+)\b/);
  if (
    inningMatch &&
    (!normalizedLeague || BASEBALL_LEAGUES.has(normalizedLeague))
  ) {
    const innings = Number(inningMatch[1]);
    if (Number.isFinite(innings) && innings > 9) {
      return `${innings} INN`;
    }
  }

  return null;
};

/**
 * Resolves a normalized ending type for a **finished** game across any sport
 * (e.g. `"OT"`, `"2OT"`, `"SO"`, `"AET"`, `"PEN"`, `"11 INN"`), or `null` when
 * the game ended in regulation or is not finished yet.
 *
 * Accepts either a single status string or an array of candidate strings (e.g.
 * `[status.name, status.shortDetail, status.detail]`) checked in order, so the
 * most informative provider token wins.
 */
export const resolveGameEndType = (
  statusOrCandidates?: string | null | Array<string | null | undefined>,
  league?: string | null,
  options?: { isFinal?: boolean; gamePeriod?: number | string | null },
): string | null => {
  const candidates = Array.isArray(statusOrCandidates)
    ? statusOrCandidates
    : [statusOrCandidates];
  const isFinal = options?.isFinal === true;

  for (const candidate of candidates) {
    const extracted = extractEndTypeFromStatusString(
      candidate,
      league,
      isFinal,
    );
    if (extracted) return extracted;
  }

  if (!isFinal) return null;

  const periodNum =
    typeof options?.gamePeriod === 'number'
      ? options.gamePeriod
      : typeof options?.gamePeriod === 'string' && options.gamePeriod.trim()
        ? Number(options.gamePeriod)
        : NaN;
  if (!Number.isFinite(periodNum)) return null;

  const normalizedLeague = (league ?? '').toUpperCase();
  const regulationPeriods = REGULATION_PERIODS_BY_LEAGUE[normalizedLeague];
  if (!regulationPeriods || periodNum <= regulationPeriods) return null;

  if (BASEBALL_LEAGUES.has(normalizedLeague)) {
    return `${periodNum} INN`;
  }
  if (HOCKEY_LEAGUES.has(normalizedLeague)) {
    // Period 5 in hockey is ambiguous without an explicit status: it is a
    // shootout (SO) in regular season and 2OT in playoffs.
    return 'OT';
  }
  const extraPeriods = periodNum - regulationPeriods;
  return extraPeriods === 1 ? 'OT' : `${extraPeriods}OT`;
};
