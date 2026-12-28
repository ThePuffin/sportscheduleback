# File: `backend/src/utils/UniversityLogos.ts`

## Purpose

Static fallback map of university/college team logos, keyed by team abbreviation.
Used as a fallback when ESPN does not provide a logo for a team during game processing
(`espnAllData.ts` `getESPNTeamLogo()`) and team mapping.

## Entry Shape

Key: team abbreviation (uppercase, 2–6 characters, e.g. `ALA`, `SMW`, `CBC`)
Value: logo URL string, or empty string `''` when no logo is available.

```typescript
export const UniversityLogos: Record<string, string> = {
  'ALA': 'https://a.espncdn.com/i/teamlogos/ncaa/500/12.png',
  'SMW': 'https://smwcathletics.com/assets/img/logo.png',
  'CBC': 'https://www.cbcmustangs.com/assets/logo.png',
  'RST': '', // no logo available
};
```

## Usage

- `espnAllData.ts`: `UniversityLogos[teamID]` — fallback after ESPN logo resolution
- `games.service.ts` `getTeamsLogo()`: `UniversityLogos[abbrev] || ''`
- `teams.service.ts`: pre-save fallback when `team.logo` is empty

## Adding Logos for Lower-Division Teams (NAIA, NCAA D2, NCCAA)

Teams from lower divisions (NAIA, NCAA D2, NCCAA) are **not stored in MongoDB**
during `POST /teams/refresh` (they are skipped in `getTeams()`), but their logos
can still be added here so they display correctly in the UI.

**Rule:** Add entries when the ESPN CDN logo is available, otherwise use the
official athletics website logo URL. Leave as `''` when no logo exists.

**Safety:** The `mergeLogosContent()` function in `teams.service.ts` never
overwrites an existing non-empty value, so a lower-division logo cannot replace
a Division 1 logo that shares the same abbreviation. Automatic file writes from
`mergeMinorLeagueLogos()` and `generateLeaguesTeamsAndColorsFiles()` only run
when `process.env.NODE_ENV === 'development'`.

## Related Files

- `frontend/constants/UniversityLogos.tsx` — frontend mirror (kept in sync by `updateLeagues.js` and `generateLeaguesTeamsAndColorsFiles()`)
- `backend/src/teams/teams.service.ts` — `mergeLogosContent()`, `mergeMinorLeagueLogos()`
- `backend/src/utils/fetchData/espnAllData.ts` — `getESPNTeamLogo()`
- `updateLeagues.js` — manual refresh script that also merges logos