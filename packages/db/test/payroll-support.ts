import { randomUUID } from 'node:crypto';
import {
  findOrCreateUser,
  withContext,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import { createTenant, randomPhone } from './helpers.js';

/**
 * Payroll test support (build program item 4, docs/payroll.md): rows written as the API writes
 * them, so the tests exercise the database's own rules (grants, CHECKs, triggers, the commit-time
 * checks) without the service in front of them. Months are fixed: the database never knows "today".
 */
export const NOV = '2026-11-01';
export const DEC = '2026-12-01';

export interface PayrollInstitute {
  tenantId: string;
  /** User ids by role. */
  owner: string;
  admin: string;
  accountant: string;
  teacher: string;
  basic: string;
  houseRent: string;
}

async function member(
  tx: TenantTx,
  tenantId: string,
  role: 'OWNER' | 'ADMIN' | 'ACCOUNTANT' | 'TEACHER',
  name: string,
) {
  const phone = randomPhone();
  const userId = await findOrCreateUser(tx, phone, name);
  await tx.membership.create({ data: { tenantId, userId, role } });
  await tx.staffProfile.create({ data: { tenantId, userId, name, phone } });
  return userId;
}

/** An institute with PAYROLL on, a person of each staff role (each with a profile), basic and house rent. */
export async function payrollInstitute(app: PrismaClient): Promise<PayrollInstitute> {
  const tenantId = (await createTenant(app, { modules: ['PAYROLL'] })).id;
  return withTenant(app, tenantId, async (tx) => {
    const owner = await member(tx, tenantId, 'OWNER', 'Owner');
    const admin = await member(tx, tenantId, 'ADMIN', 'Admin');
    const accountant = await member(tx, tenantId, 'ACCOUNTANT', 'Accountant');
    const teacher = await member(tx, tenantId, 'TEACHER', 'Teacher');
    const basic = await tx.payrollComponent.create({
      data: { tenantId, nameBn: 'মূল বেতন', kind: 'EARNING', calc: 'FIXED', systemKey: 'BASIC' },
    });
    const houseRent = await tx.payrollComponent.create({
      data: {
        tenantId,
        nameBn: 'বাড়ি ভাড়া',
        kind: 'EARNING',
        calc: 'PERCENT_OF_BASIC',
        defaultBasisPoints: 5000,
      },
    });
    return {
      tenantId,
      owner,
      admin,
      accountant,
      teacher,
      basic: basic.id,
      houseRent: houseRent.id,
    };
  });
}

/** A transaction as a signed-in person of the institute (the own-pay triggers read this person). */
export const asUser = <T>(
  app: PrismaClient,
  tenantId: string,
  userId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> => withContext(app, { tenantId, userId }, fn);

let codes = 0;

export async function addEmployee(tx: TenantTx, s: PayrollInstitute, userId: string, by = s.owner) {
  codes += 1;
  const e = await tx.payrollEmployee.create({
    data: {
      tenantId: s.tenantId,
      userId,
      employeeCode: `E-${codes}`,
      designationBn: 'শিক্ষক',
      joinedOn: new Date('2026-01-01'),
      createdById: by,
    },
  });
  return e.id;
}

/** A structure version: basic and, optionally, house rent as a percent. */
export async function addStructure(
  tx: TenantTx,
  s: PayrollInstitute,
  employeeId: string,
  basicPaisa: number,
  from = NOV,
  by = s.owner,
): Promise<string> {
  const st = await tx.payrollStructure.create({
    data: {
      tenantId: s.tenantId,
      employeeId,
      effectiveFrom: new Date(from),
      createdById: by,
    },
  });
  await tx.payrollStructureLine.create({
    data: {
      tenantId: s.tenantId,
      structureId: st.id,
      componentId: s.basic,
      amountPaisa: basicPaisa,
    },
  });
  return st.id;
}

export async function addRun(
  tx: TenantTx,
  s: PayrollInstitute,
  period = NOV,
  kind: 'MONTHLY' | 'SUPPLEMENTARY' = 'MONTHLY',
) {
  const r = await tx.payrollRun.create({
    data: { tenantId: s.tenantId, kind, period: new Date(period), createdById: s.accountant },
  });
  return r.id;
}

/** A draft payslip of `grossPaisa` (one basic line) for an employee in a run. */
export async function addPayslip(
  tx: TenantTx,
  s: PayrollInstitute,
  runId: string,
  employeeId: string,
  grossPaisa: number,
  period = NOV,
): Promise<string> {
  const p = await tx.payrollPayslip.create({
    data: {
      tenantId: s.tenantId,
      runId,
      employeeId,
      period: new Date(period),
      grossPaisa,
      netPaisa: grossPaisa,
      daysInMonth: 30,
      daysPaid: 30,
      employeeCode: 'E',
      name: 'Teacher',
      designationBn: 'শিক্ষক',
      payoutMethod: 'CASH',
    },
  });
  await tx.payrollPayslipLine.create({
    data: {
      tenantId: s.tenantId,
      payslipId: p.id,
      lineNo: 1,
      kind: 'EARNING',
      source: 'STRUCTURE',
      componentId: s.basic,
      labelBn: 'মূল বেতন',
      amountPaisa: grossPaisa,
      wantedPaisa: grossPaisa,
    },
  });
  return p.id;
}

/** The API's counter upsert: rolls back with the payslip (no gaps). */
export async function nextNumber(
  tx: TenantTx,
  series: 'PAYSLIP' | 'ADVANCE',
  year: number,
): Promise<number> {
  const [row] = await tx.$queryRaw<{ seq: number }[]>`
    INSERT INTO payroll_number_counters (id, tenant_id, series, year, next_value, updated_at)
    VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), ${series}, ${year}, 2, now())
    ON CONFLICT (tenant_id, series, year)
      DO UPDATE SET next_value = payroll_number_counters.next_value + 1, updated_at = now()
    RETURNING next_value - 1 AS seq`;
  return row!.seq;
}

/** Approve a run as the API does: number every DRAFT payslip, then the run. */
export async function approve(
  tx: TenantTx,
  runId: string,
  by: string,
  year = 2026,
): Promise<number[]> {
  const slips = await tx.payrollPayslip.findMany({
    where: { runId, status: 'DRAFT' },
    orderBy: { id: 'asc' },
  });
  const numbers: number[] = [];
  for (const p of slips) {
    const n = await nextNumber(tx, 'PAYSLIP', year);
    numbers.push(n);
    await tx.payrollPayslip.update({
      where: { id: p.id },
      data: { status: 'ISSUED', year, number: n, issuedAt: new Date() },
    });
  }
  await tx.payrollRun.update({
    where: { id: runId },
    data: { status: 'APPROVED', approvedById: by, approvedAt: new Date() },
  });
  return numbers;
}

/** 4b: an advance (or a loan in instalments) numbered from the ADVANCE counter, as the API does. */
export async function addAdvance(
  tx: TenantTx,
  s: PayrollInstitute,
  employeeId: string,
  amountPaisa: number,
  opts: {
    kind?: 'ADVANCE' | 'LOAN';
    instalmentPaisa?: number;
    opening?: boolean;
    openingRecoveredPaisa?: number;
    by?: string;
    clientRequestId?: string;
    /** Given out with its payout of the whole amount, as the API does (default; never an opening one). */
    payout?: boolean;
    /** 4c: the fund in the books it is given from (none: General). */
    fundId?: string | null;
  } = {},
): Promise<string> {
  const number = await nextNumber(tx, 'ADVANCE', 2026);
  const a = await tx.payrollAdvance.create({
    data: {
      tenantId: s.tenantId,
      employeeId,
      clientRequestId: opts.clientRequestId ?? randomUUID(),
      kind: opts.kind ?? 'ADVANCE',
      year: 2026,
      number,
      amountPaisa,
      instalmentPaisa: opts.instalmentPaisa ?? amountPaisa,
      firstPeriod: new Date(DEC),
      givenOn: new Date('2026-11-20'),
      opening: opts.opening ?? false,
      openingRecoveredPaisa: opts.openingRecoveredPaisa ?? 0,
      reason: 'চিকিৎসা',
      fundId: opts.fundId ?? null,
      createdById: opts.by ?? s.owner,
    },
  });
  if (!opts.opening && opts.payout !== false) {
    await addPayout(tx, s, employeeId, { advanceId: a.id }, amountPaisa);
  }
  return a.id;
}

/** 4b: a payout recorded (nothing is sent anywhere) to a payslip or an advance. */
export async function addPayout(
  tx: TenantTx,
  s: PayrollInstitute,
  employeeId: string,
  target: { payslipId: string } | { advanceId: string },
  amountPaisa: number,
  opts: { method?: 'CASH' | 'BANK' | 'BKASH' | 'NAGAD' | 'CHEQUE'; reference?: string } = {},
): Promise<string> {
  const o = await tx.payrollPayout.create({
    data: {
      tenantId: s.tenantId,
      employeeId,
      ...target,
      amountPaisa,
      method: opts.method ?? 'CASH',
      reference: opts.reference ?? null,
      paidOn: new Date('2026-12-02'),
      clientRequestId: randomUUID(),
      recordedById: s.accountant,
    },
  });
  return o.id;
}

/** 4b: a cash (or wallet) repayment of an advance. */
export async function addRepayment(
  tx: TenantTx,
  s: PayrollInstitute,
  employeeId: string,
  advanceId: string,
  amountPaisa: number,
  opts: { method?: 'CASH' | 'BANK' | 'BKASH' | 'NAGAD'; reference?: string } = {},
): Promise<string> {
  const r = await tx.payrollAdvanceRepayment.create({
    data: {
      tenantId: s.tenantId,
      employeeId,
      advanceId,
      amountPaisa,
      method: opts.method ?? 'CASH',
      reference: opts.reference ?? null,
      paidOn: new Date('2026-12-03'),
      clientRequestId: randomUUID(),
      recordedById: s.accountant,
    },
  });
  return r.id;
}

/** 4b: a recovery line on a draft payslip (the net goes down by it). */
export async function addRecovery(
  tx: TenantTx,
  s: PayrollInstitute,
  payslipId: string,
  advanceId: string,
  amountPaisa: number,
): Promise<void> {
  await tx.payrollPayslipLine.create({
    data: {
      tenantId: s.tenantId,
      payslipId,
      lineNo: 50,
      kind: 'DEDUCTION',
      source: 'ADVANCE_RECOVERY',
      advanceId,
      labelBn: 'অগ্রিম কর্তন',
      amountPaisa,
      wantedPaisa: amountPaisa,
    },
  });
  const p = await tx.payrollPayslip.findUniqueOrThrow({ where: { id: payslipId } });
  await tx.payrollPayslip.update({
    where: { id: payslipId },
    data: {
      deductionsPaisa: p.deductionsPaisa + amountPaisa,
      netPaisa: p.netPaisa - amountPaisa,
    },
  });
}
