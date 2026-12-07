import type { PayrollFundOption } from '@jantrik/shared';

/** Why a fund is marked: closed, or open but no longer paying salaries; null when it may pay. */
export type FundMark = 'CLOSED' | 'NOT_PAYING' | null;

/** A fund as a choice: its names and its mark. */
export interface FundChoice {
  id: string;
  nameBn: string;
  nameEn: string | null;
  restricted: boolean;
  mark: FundMark;
}

export function fundMark(f: PayrollFundOption): FundMark {
  if (!f.isActive) return 'CLOSED';
  return f.canPaySalaries ? null : 'NOT_PAYING';
}

/** The fund an id names (null: the General fund); undefined when the books have none such. */
export function fundById(
  funds: readonly PayrollFundOption[],
  id: string | null,
): PayrollFundOption | undefined {
  return id === null ? funds.find((f) => f.isGeneral) : funds.find((f) => f.id === id);
}

const choice = (f: PayrollFundOption): FundChoice => ({
  id: f.id,
  nameBn: f.nameBn,
  nameEn: f.nameEn,
  restricted: f.restricted,
  mark: fundMark(f),
});

/** Whether a fund id is another than General (null is General). */
const notGeneral = (funds: readonly PayrollFundOption[], id: string | null) =>
  id !== null && fundById(funds, id)?.isGeneral !== true;

/**
 * The run screen's fund on a draft payslip (4c; review round 1 of #84): `own` is the person's own
 * fund (the empty choice; unknown while another is chosen), `options` every fund that may pay
 * salaries but the person's own (so General is offered whenever the person's fund is another). A
 * chosen fund that can no longer pay stays first, marked, so it shows as itself. Null when there
 * is nothing to choose and nothing to show: only General may pay and the payslip is General's.
 */
export function payslipFundChoices(
  funds: readonly PayrollFundOption[],
  p: { fundId: string | null; fundChosen: boolean },
): { own: FundChoice | null; options: FundChoice[] } | null {
  const payable = funds.filter((f) => f.canPaySalaries);
  if (!payable.some((f) => !f.isGeneral) && !notGeneral(funds, p.fundId)) return null;
  const ownFund = p.fundChosen ? undefined : fundById(funds, p.fundId);
  const options = payable.filter((f) => f.id !== ownFund?.id).map(choice);
  const chosen = p.fundChosen ? fundById(funds, p.fundId) : undefined;
  if (chosen && !chosen.canPaySalaries) options.unshift(choice(chosen));
  return { own: ownFund ? choice(ownFund) : null, options };
}

/**
 * The employee form's paying fund (4c; review round 1 of #84): the funds other than General that
 * may pay salaries (General is the empty choice), and the person's fund first, marked, when it can
 * no longer pay (shown as itself, never as General). Null when there is nothing to choose and
 * nothing to show.
 */
export function employeeFundChoices(
  funds: readonly PayrollFundOption[],
  current: string | null,
): FundChoice[] | null {
  const options = funds.filter((f) => f.canPaySalaries && !f.isGeneral).map(choice);
  const mine = notGeneral(funds, current) ? fundById(funds, current) : undefined;
  if (mine && !mine.canPaySalaries) options.unshift(choice(mine));
  return options.length ? options : null;
}
