import {
  isTerminalGameStatus,
  resolveGameEndType,
  TERMINAL_GAME_STATUSES,
} from './gameStatus';

describe('isTerminalGameStatus', () => {
  it('accepts the canonical terminal statuses', () => {
    for (const status of TERMINAL_GAME_STATUSES) {
      expect(isTerminalGameStatus(status)).toBe(true);
    }
  });

  it('accepts suffixed and lowercase variants', () => {
    expect(isTerminalGameStatus('FINAL AET')).toBe(true);
    expect(isTerminalGameStatus('FINAL PEN')).toBe(true);
    expect(isTerminalGameStatus('final')).toBe(true);
    expect(isTerminalGameStatus('Final')).toBe(true);
    expect(isTerminalGameStatus('FULL TIME')).toBe(true);
  });

  it('rejects a game that is not decided', () => {
    expect(isTerminalGameStatus(undefined)).toBe(false);
    expect(isTerminalGameStatus(null)).toBe(false);
    expect(isTerminalGameStatus('')).toBe(false);
    expect(isTerminalGameStatus('SCHEDULED')).toBe(false);
    expect(isTerminalGameStatus('IN_PROGRESS')).toBe(false);
    expect(isTerminalGameStatus('DELAYED')).toBe(false);
    expect(isTerminalGameStatus('2ND HALF')).toBe(false);
  });

  it('does not match a status merely containing a word', () => {
    expect(isTerminalGameStatus('NOT FINAL YET')).toBe(false);
    expect(isTerminalGameStatus('PRE')).toBe(false);
  });
});

describe('resolveGameEndType', () => {
  it('distinguishes OT, multi-OT, SO, AET, PEN and baseball extra innings', () => {
    expect(resolveGameEndType('Final/OT', 'NHL')).toBe('OT');
    expect(resolveGameEndType('STATUS_FINAL_OT', 'NHL')).toBe('OT');
    expect(resolveGameEndType('Final/2OT', 'NHL')).toBe('2OT');
    expect(resolveGameEndType('Final/SO', 'NHL')).toBe('SO');
    expect(resolveGameEndType('STATUS_FINAL_SO', 'PWHL')).toBe('SO');
    expect(resolveGameEndType('Final/OT', 'NBA')).toBe('OT');
    expect(resolveGameEndType('Final/3OT', 'NBA')).toBe('3OT');
    expect(resolveGameEndType('Final/OT', 'NFL')).toBe('OT');
    expect(resolveGameEndType('STATUS_FINAL_AET', 'MLS')).toBe('AET');
    expect(resolveGameEndType('FT-AET', 'NWSL')).toBe('AET');
    expect(resolveGameEndType('STATUS_FINAL_PEN', 'MLS')).toBe('PEN');
    expect(resolveGameEndType('FT-Pen', 'MLS')).toBe('PEN');
    expect(resolveGameEndType('Final/11', 'MLB')).toBe('11 INN');
    expect(resolveGameEndType('Final/10', 'NCCABB')).toBe('10 INN');
  });

  it('prefers the most specific status string in a candidate list', () => {
    expect(
      resolveGameEndType(['Final/2OT', 'STATUS_FINAL_OT'], 'NHL', {
        isFinal: true,
        gamePeriod: 5,
      }),
    ).toBe('2OT');
    expect(
      resolveGameEndType(['Final/SO', 'STATUS_FINAL'], 'NHL', {
        isFinal: true,
        gamePeriod: 5,
      }),
    ).toBe('SO');
  });

  it('ignores regulation finals, shortened baseball games, and live statuses', () => {
    expect(resolveGameEndType('Final', 'NHL')).toBeNull();
    expect(resolveGameEndType('FINISHED', 'NBA')).toBeNull();
    expect(resolveGameEndType('Final/7', 'MLB')).toBeNull();
    expect(resolveGameEndType('Final/10', 'NBA')).toBeNull();
    expect(resolveGameEndType('2nd OT', 'NHL')).toBeNull();
    expect(resolveGameEndType('OT', 'NBA')).toBeNull();
    expect(resolveGameEndType('In SO', 'NHL')).toBeNull();
  });

  it('falls back to league regulation periods when finished without a suffix', () => {
    expect(
      resolveGameEndType('FINISHED', 'NHL', { isFinal: true, gamePeriod: 4 }),
    ).toBe('OT');
    expect(
      resolveGameEndType('FINISHED', 'NHL', { isFinal: true, gamePeriod: 5 }),
    ).toBe('OT');
    expect(
      resolveGameEndType('FINISHED', 'NHL', { isFinal: true, gamePeriod: 3 }),
    ).toBeNull();
    expect(
      resolveGameEndType('FINISHED', 'NBA', { isFinal: true, gamePeriod: 6 }),
    ).toBe('2OT');
    expect(
      resolveGameEndType('FINISHED', 'NCAAB', { isFinal: true, gamePeriod: 3 }),
    ).toBe('OT');
    expect(
      resolveGameEndType('FINISHED', 'WNCAAB', {
        isFinal: true,
        gamePeriod: 4,
      }),
    ).toBeNull();
    expect(
      resolveGameEndType('FINISHED', 'MLB', { isFinal: true, gamePeriod: 12 }),
    ).toBe('12 INN');
    expect(
      resolveGameEndType('FINISHED', 'MLS', { isFinal: true, gamePeriod: 4 }),
    ).toBeNull();
    expect(
      resolveGameEndType('FINISHED', 'OLYMPICS-MEN', {
        isFinal: true,
        gamePeriod: 4,
      }),
    ).toBeNull();
  });
});
