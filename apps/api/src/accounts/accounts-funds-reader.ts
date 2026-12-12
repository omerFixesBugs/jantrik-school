import { Injectable, Module } from '@nestjs/common';
import { fundPaysSalaries, type PayrollFundOption } from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';

/** Why a fund may not pay salaries now (null: it may). */
export type SalaryFundProblem =
  'FUND_UNKNOWN' | 'FUND_CLOSED' | 'FUND_RESTRICTED' | 'FUND_DONATION';

/**
 * The books' funds as payroll reads them (build program item 4c, docs/accounts.md → Posting):
 * which funds may pay salaries (open; "pays salaries" on, or unrestricted and holding no donation
 * fund's money; review round 1 of #84), so payroll never reads `account_funds` itself. Read only,
 * in the caller's transaction.
 */
@Injectable()
export class AccountsFundsReader {
  constructor(private readonly db: Db) {}

  /**
   * Every fund, General first, with whether it may pay salaries now: a payslip's or a person's
   * fund always shows by its own name, marked when it can no longer pay (review round 1 of #84).
   */
  async salaryFunds(): Promise<PayrollFundOption[]> {
    const rows = await this.db.tx.accountFund.findMany({
      orderBy: [
        { isActive: 'desc' },
        { isGeneral: 'desc' },
        { sortOrder: 'asc' },
        { nameBn: 'asc' },
      ],
    });
    const linked = await this.donationLinked();
    return rows.map((f) => ({
      id: f.id,
      nameBn: f.nameBn,
      nameEn: f.nameEn,
      isGeneral: f.isGeneral,
      restricted: f.restricted,
      isActive: f.isActive,
      canPaySalaries: fundPaysSalaries({ ...f, donationLinked: linked.has(f.id) }),
    }));
  }

  /** Why this fund may not pay salaries now, or null when it may. */
  async salaryFundProblem(id: string): Promise<SalaryFundProblem | null> {
    const f = await this.db.tx.accountFund.findFirst({ where: { id } });
    if (!f) return 'FUND_UNKNOWN';
    if (!f.isActive) return 'FUND_CLOSED';
    if (f.paysSalaries) return null;
    if (f.restricted) return 'FUND_RESTRICTED';
    if ((await this.donationLinked()).has(f.id)) return 'FUND_DONATION';
    return null;
  }

  /**
   * A fund chosen to pay salaries: 422 `FUND_UNKNOWN` (not this institute's), `FUND_CLOSED`,
   * `FUND_RESTRICTED` (restricted, "pays salaries" off) or `FUND_DONATION` (holding a donation
   * fund's money, "pays salaries" off). The database checks the same.
   */
  async requireSalaryFund(id: string): Promise<void> {
    const problem = await this.salaryFundProblem(id);
    if (problem) throw apiError(422, problem, SALARY_FUND_MESSAGES[problem]);
  }

  /** Whether the fund is General (an id of another institute's fund is not). */
  async isGeneral(id: string): Promise<boolean> {
    const f = await this.db.tx.accountFund.findFirst({
      where: { id },
      select: { isGeneral: true },
    });
    return f?.isGeneral === true;
  }

  private async donationLinked(): Promise<Set<string>> {
    const maps = await this.db.tx.accountsPostingMap.findMany({
      where: { kind: 'DONATION_FUND' },
      select: { fundId: true },
    });
    return new Set(maps.flatMap((m) => m.fundId ?? []));
  }
}

const SALARY_FUND_MESSAGES: Record<SalaryFundProblem, string> = {
  FUND_UNKNOWN: 'Fund not found',
  FUND_CLOSED: 'This fund is closed',
  FUND_RESTRICTED: 'A restricted fund pays salaries only when it says so (accounts setup)',
  FUND_DONATION: 'A donation fund’s fund pays salaries only when it says so (accounts setup)',
};

/** The books' funds for payroll: a module of its own, so payroll imports only this. */
@Module({ providers: [AccountsFundsReader], exports: [AccountsFundsReader] })
export class AccountsFundsReaderModule {}
