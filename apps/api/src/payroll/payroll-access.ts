import { Injectable } from '@nestjs/common';
import {
  todayAt,
  type IsoDate,
  type PayrollRounding,
  type PayrollSettingsView,
} from '@jantrik/shared';
import type { Role } from '@jantrik/db';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

/** PY-5: nobody changes their own pay (an OWNER may; the approval screen flags it). */
export const ownPay = () => apiError(403, 'OWN_PAY', 'Nobody changes their own pay');

export const PAYROLL_SETTINGS_DEFAULTS: PayrollSettingsView = {
  adminsApprove: false,
  rounding: 'TAKA',
  payslipNote: null,
};

/**
 * Who is asking and what they may do in payroll (build program item 4, docs/payroll.md → Who does
 * what), today in the institute's timezone, and the settings (defaults until saved).
 */
@Injectable()
export class PayrollAccess {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: TenantAccessService,
    private readonly clock: Clock,
  ) {}

  me(): string {
    return this.context.requirePrincipal().userId;
  }

  async roles(): Promise<Role[]> {
    const p = this.context.requirePrincipal();
    return this.access.getRoles(p.tenantId!, p.userId);
  }

  async isOwner(): Promise<boolean> {
    return (await this.roles()).includes('OWNER');
  }

  /** OWNER or ADMIN: set up, edit employees and structures (PY-29). */
  async manages(): Promise<boolean> {
    const roles = await this.roles();
    return roles.includes('OWNER') || roles.includes('ADMIN');
  }

  /** The OWNER approves; an ADMIN too when the setting allows (PY-4). */
  async mayApprove(settings: PayrollSettingsView): Promise<boolean> {
    const roles = await this.roles();
    return roles.includes('OWNER') || (settings.adminsApprove && roles.includes('ADMIN'));
  }

  /**
   * Refuses a change to the caller's own pay (403 OWN_PAY) unless the caller is an OWNER (the
   * PY-5 exception). The database refuses it too (`payroll_own_pay_check`).
   */
  async refuseOwn(userId: string): Promise<void> {
    if (userId === this.me() && !(await this.isOwner())) throw ownPay();
  }

  async today(): Promise<IsoDate> {
    return this.dayOf(this.clock.now());
  }

  /** The institute's day at a moment (its timezone). */
  async dayOf(at: Date): Promise<IsoDate> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return todayAt(t.timezone, at);
  }

  now(): Date {
    return this.clock.now();
  }

  async settings(): Promise<PayrollSettingsView> {
    const s = await this.db.tx.payrollSettings.findFirst();
    if (!s) return { ...PAYROLL_SETTINGS_DEFAULTS };
    return {
      adminsApprove: s.adminsApprove,
      rounding: s.rounding as PayrollRounding,
      payslipNote: s.payslipNote,
    };
  }
}
