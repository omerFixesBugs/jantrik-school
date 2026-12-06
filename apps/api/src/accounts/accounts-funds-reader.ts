import { Injectable, Module } from '@nestjs/common';
import type { PayrollFundOption } from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';

/**
 * The books' funds as payroll reads them (build program item 4c, docs/accounts.md → Posting):
 * which funds may pay salaries (open; unrestricted, or restricted with "pays salaries" on), so
 * payroll never reads `account_funds` itself. Read only, in the caller's transaction.
 */
@Injectable()
export class AccountsFundsReader {
  constructor(private readonly db: Db) {}

  /** The funds that may pay salaries, General first. */
  async salaryFunds(): Promise<PayrollFundOption[]> {
    const rows = await this.db.tx.accountFund.findMany({
      where: { isActive: true, OR: [{ restricted: false }, { paysSalaries: true }] },
      orderBy: [{ isGeneral: 'desc' }, { sortOrder: 'asc' }, { nameBn: 'asc' }],
      select: { id: true, nameBn: true, nameEn: true, isGeneral: true, restricted: true },
    });
    return rows;
  }

  /**
   * A fund chosen to pay salaries: 422 `FUND_UNKNOWN` (not this institute's), `FUND_CLOSED`, or
   * `FUND_RESTRICTED` (restricted, "pays salaries" off). The database checks the same.
   */
  async requireSalaryFund(id: string): Promise<void> {
    const f = await this.db.tx.accountFund.findFirst({ where: { id } });
    if (!f) throw apiError(422, 'FUND_UNKNOWN', 'Fund not found');
    if (!f.isActive) throw apiError(422, 'FUND_CLOSED', 'This fund is closed');
    if (f.restricted && !f.paysSalaries) {
      throw apiError(
        422,
        'FUND_RESTRICTED',
        'A restricted fund pays salaries only when it says so (accounts setup)',
      );
    }
  }
}

/** The books' funds for payroll: a module of its own, so payroll imports only this. */
@Module({ providers: [AccountsFundsReader], exports: [AccountsFundsReader] })
export class AccountsFundsReaderModule {}
