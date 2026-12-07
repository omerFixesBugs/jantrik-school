import { PAYROLL_PAY_MANY_MAX } from '@jantrik/shared';

/**
 * The payslips pay many starts with for a method: those paid that way, in the list's order, at
 * most PAYROLL_PAY_MANY_MAX (review round 2 of #82); the rest are paid in a second batch.
 */
export function payManyChoice(
  rows: readonly { payslipId: string; payoutMethod: string | null }[],
  method: string,
): Set<string> {
  return new Set(
    rows
      .filter((r) => r.payoutMethod === method)
      .slice(0, PAYROLL_PAY_MANY_MAX)
      .map((r) => r.payslipId),
  );
}

/** More chosen by hand than one request takes (the API refuses it): choose fewer. */
export const payManyTooMany = (chosen: number): boolean => chosen > PAYROLL_PAY_MANY_MAX;
