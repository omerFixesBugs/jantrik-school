import { Injectable, Module } from '@nestjs/common';
import { dateToDb, todayAt } from '@jantrik/shared';
import { Clock } from '../common/clock.js';
import { Db } from '../tenancy/db.service.js';

/** A designation as payroll keeps it (Bangla required, English optional). */
export interface PayrollDesignation {
  bn: string;
  en: string | null;
}

/**
 * Payroll's designations as other modules read them (the website's "add from staff", item 8c
 * phase 2a, P2-8c.22), so they never read `payroll_employees` themselves. Read only, in the
 * caller's transaction; the designation and nothing else: never pay, codes, dates or accounts.
 */
@Injectable()
export class PayrollDesignations {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /**
   * Each person's designation on payroll now, by user id. Only a current payroll row counts: no
   * leaving date, or one from today on in the institute's timezone (payroll pays until then).
   * Someone not on payroll, or who has left it, is absent.
   */
  async byUser(userIds: readonly string[]): Promise<Map<string, PayrollDesignation>> {
    const out = new Map<string, PayrollDesignation>();
    if (userIds.length === 0) return out;
    const tenant = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const today = dateToDb(todayAt(tenant.timezone, this.clock.now()));
    const rows = await this.db.tx.payrollEmployee.findMany({
      where: {
        userId: { in: [...userIds] },
        OR: [{ leftOn: null }, { leftOn: { gte: today } }],
      },
      select: { userId: true, designationBn: true, designationEn: true },
    });
    for (const r of rows) out.set(r.userId, { bn: r.designationBn, en: r.designationEn });
    return out;
  }
}

/** Payroll's designations: a module of its own, so a reader imports only this. */
@Module({ providers: [PayrollDesignations], exports: [PayrollDesignations] })
export class PayrollDesignationsModule {}
