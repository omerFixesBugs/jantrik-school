import { describe, expect, it } from 'vitest';
import { financialYearEdit, lockDateEdit, monthChoice } from './accounts-settings';

describe('the books’ financial year start month (phase 2 item 7c, the owner, 20 Dec 2026)', () => {
  const updatedAt = '2026-12-20T04:05:06.789Z';
  const settings = { financialYearStartMonth: 7, updatedAt };

  it('sends only the month with the settings’ updatedAt; the month already set is nothing', () => {
    expect(financialYearEdit(settings, 1)).toEqual({ financialYearStartMonth: 1, updatedAt });
    expect(financialYearEdit(settings, 12)).toEqual({ financialYearStartMonth: 12, updatedAt });
    expect(financialYearEdit(settings, 7)).toBeNull();
    expect(financialYearEdit(settings, null)).toBeNull();
  });

  it('the select’s value: a month from 1 to 12, else nothing', () => {
    expect(monthChoice('1')).toBe(1);
    expect(monthChoice('12')).toBe(12);
    for (const v of ['', '0', '13', '7.5', 'x', ' 7']) expect(monthChoice(v), v).toBeNull();
  });
});

describe('the lock date’s Save and Remove (review round 2 of #170)', () => {
  const updatedAt = '2026-12-20T04:05:06.789Z';

  it('sends the lock date with the settings’ updatedAt; the date already set is nothing', () => {
    const none = { lockDate: null, updatedAt };
    expect(lockDateEdit(none, '2026-12-01')).toEqual({ lockDate: '2026-12-01', updatedAt });
    expect(lockDateEdit(none, '')).toBeNull();
    const locked = { lockDate: '2026-12-01', updatedAt };
    expect(lockDateEdit(locked, '2026-12-01')).toBeNull();
    expect(lockDateEdit(locked, '2026-12-10')).toEqual({ lockDate: '2026-12-10', updatedAt });
  });

  it('an empty date, or Remove, takes the lock off, with the updatedAt too', () => {
    const locked = { lockDate: '2026-12-01', updatedAt };
    expect(lockDateEdit(locked, '')).toEqual({ lockDate: null, updatedAt });
  });
});
