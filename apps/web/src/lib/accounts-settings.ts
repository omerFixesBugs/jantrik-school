import type { AccountsSettingsView } from '@jantrik/shared';

/**
 * The body of PATCH /accounts/setup for the financial year's start month (phase 2 item 7c, the
 * owner's decisions of 20 Dec 2026): the month with the settings' `updatedAt`, so a change someone
 * made meanwhile is 409 STALE instead of undone (#175's version check). Null when it is the month
 * already set, or no month.
 */
export function financialYearEdit(
  settings: Pick<AccountsSettingsView, 'financialYearStartMonth' | 'updatedAt'>,
  month: number | null,
): { financialYearStartMonth: number; updatedAt: string } | null {
  if (month === null || month === settings.financialYearStartMonth) return null;
  return { financialYearStartMonth: month, updatedAt: settings.updatedAt };
}

/** The start month select's value as a month (1–12), or null for anything else. */
export function monthChoice(value: string): number | null {
  if (!/^\d{1,2}$/.test(value)) return null;
  const month = Number(value);
  return month >= 1 && month <= 12 ? month : null;
}

/**
 * The body of PATCH /accounts/setup for the lock date's Save (the date typed) and Remove (''):
 * the date, or null to take the lock off, with the settings' `updatedAt`, as every settings write
 * carries (review round 2 of #170). Null when it is the lock already set.
 */
export function lockDateEdit(
  settings: Pick<AccountsSettingsView, 'lockDate' | 'updatedAt'>,
  typed: string,
): { lockDate: string | null; updatedAt: string } | null {
  const lockDate = typed || null;
  if (lockDate === settings.lockDate) return null;
  return { lockDate, updatedAt: settings.updatedAt };
}
