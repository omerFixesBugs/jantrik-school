import { Injectable, Module } from '@nestjs/common';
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
  constructor(private readonly db: Db) {}

  /** Each person's designation on payroll, by user id (someone not on payroll is absent). */
  async byUser(userIds: readonly string[]): Promise<Map<string, PayrollDesignation>> {
    const out = new Map<string, PayrollDesignation>();
    if (userIds.length === 0) return out;
    const rows = await this.db.tx.payrollEmployee.findMany({
      where: { userId: { in: [...userIds] } },
      select: { userId: true, designationBn: true, designationEn: true },
    });
    for (const r of rows) out.set(r.userId, { bn: r.designationBn, en: r.designationEn });
    return out;
  }
}

/** Payroll's designations: a module of its own, so a reader imports only this. */
@Module({ providers: [PayrollDesignations], exports: [PayrollDesignations] })
export class PayrollDesignationsModule {}
