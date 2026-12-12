import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  DEFAULT_PAYROLL_COMPONENTS,
  dateFromDb,
  dateToDb,
  maskAccount,
  monthOf,
  monthStart,
  type componentSchema,
  type componentUpdateSchema,
  type employeeSchema,
  type employeeUpdateSchema,
  type PayrollComponentView,
  type PayrollEmployeeDetail,
  type PayrollEmployeeView,
  type payrollSettingsSchema,
  type PayrollSettingsView,
  type PayrollSetupView,
  type PayrollStaffCandidate,
  type PayrollStructureView,
  type structureSchema,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AccountsFundsReader } from '../accounts/accounts-funds-reader.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { staffNames } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { PayrollAccess } from './payroll-access.js';

type EmployeeRow = Prisma.PayrollEmployeeGetPayload<object>;
type ComponentRow = Prisma.PayrollComponentGetPayload<object>;
type StructureRow = Prisma.PayrollStructureGetPayload<{
  include: { lines: { include: { component: true } } };
}>;

export const componentView = (c: ComponentRow): PayrollComponentView => ({
  id: c.id,
  nameBn: c.nameBn,
  nameEn: c.nameEn,
  kind: c.kind,
  calc: c.calc,
  defaultAmountPaisa: c.defaultAmountPaisa,
  defaultBasisPoints: c.defaultBasisPoints,
  systemKey: c.systemKey,
  taxable: c.taxable,
  sortOrder: c.sortOrder,
  isActive: c.isActive,
});

export const structureView = (s: StructureRow): PayrollStructureView => ({
  id: s.id,
  month: monthOf(dateFromDb(s.effectiveFrom)),
  note: s.note,
  createdAt: s.createdAt.toISOString(),
  lines: [...s.lines]
    .sort((a, b) => a.component.sortOrder - b.component.sortOrder)
    .map((l) => ({
      componentId: l.componentId,
      nameBn: l.component.nameBn,
      nameEn: l.component.nameEn,
      kind: l.component.kind,
      amountPaisa: l.amountPaisa,
      basisPoints: l.basisPoints,
    })),
});

/**
 * The version in force for a month: the latest `effective_from` on or before the month's first
 * day, ties by the latest written (a correction of a month is a newer version, PB-3).
 */
export function structureInForce<T extends { effectiveFrom: Date; createdAt: Date }>(
  versions: T[],
  month: string,
): T | null {
  const start = dateToDb(monthStart(month)).getTime();
  let best: T | null = null;
  for (const v of versions) {
    if (v.effectiveFrom.getTime() > start) continue;
    if (
      !best ||
      v.effectiveFrom.getTime() > best.effectiveFrom.getTime() ||
      (v.effectiveFrom.getTime() === best.effectiveFrom.getTime() &&
        v.createdAt.getTime() > best.createdAt.getTime())
    ) {
      best = v;
    }
  }
  return best;
}

/** The payout account as an audit row may hold it: masked (PY-6, last 4). */
function auditable(e: {
  payoutMethod: string;
  bankName?: string | null;
  bankBranch?: string | null;
  bankAccountNo?: string | null;
  bankRoutingNo?: string | null;
  walletNo?: string | null;
}) {
  return {
    payoutMethod: e.payoutMethod,
    bankName: e.bankName ?? null,
    bankBranch: e.bankBranch ?? null,
    bankAccountNo: maskAccount(e.bankAccountNo),
    bankRoutingNo: maskAccount(e.bankRoutingNo),
    walletNo: maskAccount(e.walletNo),
  };
}

const ACCOUNT_FIELDS = [
  'payoutMethod',
  'bankName',
  'bankBranch',
  'bankAccountNo',
  'bankRoutingNo',
  'walletNo',
] as const;

/**
 * Payroll's setup (build program item 4a, docs/payroll.md): settings, components, who is on
 * payroll and where their salary goes, and salary structures (immutable versions by month).
 */
@Injectable()
export class PayrollService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: PayrollAccess,
    private readonly funds: AccountsFundsReader,
  ) {}

  async setup(): Promise<PayrollSetupView> {
    const settings = await this.access.settings();
    const components = await this.db.tx.payrollComponent.findMany({
      orderBy: [{ sortOrder: 'asc' }, { nameBn: 'asc' }],
    });
    return {
      settings,
      components: components.map(componentView),
      today: await this.access.today(),
      canManage: await this.access.manages(),
      canApprove: await this.access.mayApprove(settings),
      canVoid: await this.access.isOwner(),
      funds: await this.funds.salaryFunds(),
      canSetApprovers: await this.access.isOwner(),
      // 4b: after the first approved monthly run an opening balance is the owner's alone.
      openingOwnerOnly:
        (await this.db.tx.payrollRun.findFirst({
          where: { kind: 'MONTHLY', status: 'APPROVED' },
          select: { id: true },
        })) !== null,
    };
  }

  async saveSettings(input: z.output<typeof payrollSettingsSchema>): Promise<PayrollSettingsView> {
    const tenantId = (await this.db.tx.tenant.findFirstOrThrow({ select: { id: true } })).id;
    const old = await this.access.settings();
    // Only the owner lets admins approve (or stops them); the database checks it too.
    if (input.adminsApprove !== old.adminsApprove && !(await this.access.isOwner())) {
      throw apiError(403, 'OWNER_ONLY', 'Only the owner lets admins approve pay runs');
    }
    const data = {
      adminsApprove: input.adminsApprove,
      rounding: input.rounding,
      payslipNote: input.payslipNote ?? null,
      updatedById: this.access.me(),
    };
    const row = await this.db.tx.payrollSettings.upsert({
      where: { tenantId },
      create: { tenantId, ...data },
      update: data,
    });
    await this.audit.record({
      entity: 'payroll_settings',
      entityId: row.id,
      action: 'UPDATE',
      oldValues: { ...old },
      newValues: { ...(await this.access.settings()) },
    });
    return this.access.settings();
  }

  async createComponent(input: z.output<typeof componentSchema>): Promise<PayrollComponentView> {
    const tenantId = (await this.db.tx.tenant.findFirstOrThrow({ select: { id: true } })).id;
    if (await this.db.tx.payrollComponent.findFirst({ where: { nameBn: input.nameBn } })) {
      throw apiError(409, 'NAME_TAKEN', 'A component of this name exists');
    }
    const row = await this.db.tx.payrollComponent.create({
      data: {
        tenantId,
        nameBn: input.nameBn,
        nameEn: input.nameEn ?? null,
        kind: input.kind,
        calc: input.calc,
        defaultAmountPaisa: input.calc === 'FIXED' ? (input.defaultAmountPaisa ?? null) : null,
        defaultBasisPoints:
          input.calc === 'PERCENT_OF_BASIC' ? (input.defaultBasisPoints ?? null) : null,
        taxable: input.taxable ?? false,
        sortOrder: input.sortOrder ?? 100,
      },
    });
    await this.audit.record({
      entity: 'payroll_component',
      entityId: row.id,
      action: 'CREATE',
      newValues: componentView(row) as unknown as Prisma.InputJsonValue,
    });
    return componentView(row);
  }

  /** "Create the usual components" (PY-7): those missing by system key or name; safe to repeat. */
  async createDefaults(): Promise<{ created: number }> {
    const tenantId = (await this.db.tx.tenant.findFirstOrThrow({ select: { id: true } })).id;
    const existing = await this.db.tx.payrollComponent.findMany();
    let created = 0;
    for (const c of DEFAULT_PAYROLL_COMPONENTS) {
      const have = existing.some(
        (e) => (c.systemKey && e.systemKey === c.systemKey) || e.nameBn === c.nameBn,
      );
      if (have) continue;
      const row = await this.db.tx.payrollComponent.create({ data: { tenantId, ...c } });
      await this.audit.record({
        entity: 'payroll_component',
        entityId: row.id,
        action: 'CREATE',
        newValues: componentView(row) as unknown as Prisma.InputJsonValue,
      });
      created += 1;
    }
    return { created };
  }

  async updateComponent(
    id: string,
    input: z.output<typeof componentUpdateSchema>,
  ): Promise<PayrollComponentView> {
    const old = await this.db.tx.payrollComponent.findFirst({ where: { id } });
    if (!old) throw new NotFoundException('Component not found');
    const calc = input.calc ?? old.calc;
    if (old.systemKey === 'BASIC' && calc !== 'FIXED') {
      throw apiError(422, 'BASIC_FIXED', 'The basic is a fixed amount');
    }
    if (input.nameBn && input.nameBn !== old.nameBn) {
      if (await this.db.tx.payrollComponent.findFirst({ where: { nameBn: input.nameBn } })) {
        throw apiError(409, 'NAME_TAKEN', 'A component of this name exists');
      }
    }
    const row = await this.db.tx.payrollComponent.update({
      where: { id },
      data: {
        nameBn: input.nameBn,
        nameEn: input.nameEn === undefined ? undefined : input.nameEn,
        calc,
        defaultAmountPaisa:
          calc === 'FIXED'
            ? input.defaultAmountPaisa === undefined
              ? old.defaultAmountPaisa
              : input.defaultAmountPaisa
            : null,
        defaultBasisPoints:
          calc === 'PERCENT_OF_BASIC'
            ? input.defaultBasisPoints === undefined
              ? old.defaultBasisPoints
              : input.defaultBasisPoints
            : null,
        taxable: input.taxable,
        sortOrder: input.sortOrder,
        isActive: input.isActive,
      },
    });
    await this.audit.record({
      entity: 'payroll_component',
      entityId: id,
      action: 'UPDATE',
      oldValues: componentView(old) as unknown as Prisma.InputJsonValue,
      newValues: componentView(row) as unknown as Prisma.InputJsonValue,
    });
    return componentView(row);
  }

  // ─────────────────────────── Employees ───────────────────────────

  private async views(rows: EmployeeRow[]): Promise<PayrollEmployeeView[]> {
    const names = await staffNames(
      this.db.tx,
      rows.map((r) => r.userId),
    );
    const month = monthOf(await this.access.today());
    const structures = await this.db.tx.payrollStructure.findMany({
      where: { employeeId: { in: rows.map((r) => r.id) } },
      include: { lines: { include: { component: true } } },
    });
    return rows.map((e) => {
      const mine = structures.filter((s) => s.employeeId === e.id);
      const now = structureInForce(mine, month);
      const basic = now?.lines.find((l) => l.component.systemKey === 'BASIC');
      return {
        id: e.id,
        userId: e.userId,
        name: names.get(e.userId)?.name ?? '',
        nameBn: names.get(e.userId)?.nameBn ?? null,
        employeeCode: e.employeeCode,
        designationBn: e.designationBn,
        designationEn: e.designationEn,
        joinedOn: dateFromDb(e.joinedOn),
        leftOn: e.leftOn ? dateFromDb(e.leftOn) : null,
        status: e.status,
        payoutMethod: e.payoutMethod,
        bankName: e.bankName,
        bankBranch: e.bankBranch,
        bankAccountNo: e.bankAccountNo,
        bankRoutingNo: e.bankRoutingNo,
        walletNo: e.walletNo,
        tin: e.tin,
        accountChangedAt: e.accountChangedAt?.toISOString() ?? null,
        payingFundId: e.payingFundId,
        basicPaisa: basic?.amountPaisa ?? null,
      };
    });
  }

  async employees(): Promise<PayrollEmployeeView[]> {
    const rows = await this.db.tx.payrollEmployee.findMany({ orderBy: { employeeCode: 'asc' } });
    return this.views(rows);
  }

  async employee(id: string): Promise<PayrollEmployeeDetail> {
    const row = await this.db.tx.payrollEmployee.findFirst({ where: { id } });
    if (!row) throw new NotFoundException('Employee not found');
    const [view] = await this.views([row]);
    const structures = await this.db.tx.payrollStructure.findMany({
      where: { employeeId: id },
      include: { lines: { include: { component: true } } },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    });
    return { ...view!, structures: structures.map(structureView) };
  }

  /** Staff profiles not on payroll yet (any invitation state, PY-2). */
  async candidates(): Promise<PayrollStaffCandidate[]> {
    const on = await this.db.tx.payrollEmployee.findMany({ select: { userId: true } });
    const profiles = await this.db.tx.staffProfile.findMany({
      where: { userId: { notIn: on.map((o) => o.userId) } },
      orderBy: { name: 'asc' },
      select: { userId: true, name: true, nameBn: true },
    });
    return profiles;
  }

  async createEmployee(input: z.output<typeof employeeSchema>): Promise<PayrollEmployeeView> {
    await this.access.refuseOwn(input.userId);
    const tenantId = (await this.db.tx.tenant.findFirstOrThrow({ select: { id: true } })).id;
    if (!(await this.db.tx.staffProfile.findFirst({ where: { userId: input.userId } }))) {
      throw new NotFoundException('Staff member not found');
    }
    if (await this.db.tx.payrollEmployee.findFirst({ where: { userId: input.userId } })) {
      throw apiError(409, 'ALREADY_ON_PAYROLL', 'This person is on payroll already');
    }
    if (
      await this.db.tx.payrollEmployee.findFirst({ where: { employeeCode: input.employeeCode } })
    ) {
      throw apiError(409, 'CODE_TAKEN', 'This employee code is used');
    }
    if (input.payingFundId) await this.funds.requireSalaryFund(input.payingFundId);
    const row = await this.db.tx.payrollEmployee.create({
      data: {
        tenantId,
        userId: input.userId,
        ...this.fields(input),
        payingFundId: input.payingFundId ?? null,
        createdById: this.access.me(),
      },
    });
    await this.audit.record({
      entity: 'payroll_employee',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        userId: row.userId,
        employeeCode: row.employeeCode,
        designationBn: row.designationBn,
        joinedOn: dateFromDb(row.joinedOn),
        payingFundId: row.payingFundId,
        ...auditable(row),
      },
    });
    const [view] = await this.views([row]);
    return view!;
  }

  private fields(input: z.output<typeof employeeUpdateSchema>) {
    const m = input.payoutMethod;
    return {
      employeeCode: input.employeeCode,
      designationBn: input.designationBn,
      designationEn: input.designationEn ?? null,
      joinedOn: dateToDb(input.joinedOn),
      leftOn: input.leftOn ? dateToDb(input.leftOn) : null,
      status: input.leftOn ? ('LEFT' as const) : ('ACTIVE' as const),
      tin: input.tin ?? null,
      payoutMethod: m,
      // Only what the method uses is kept: a bank account stays with BANK, a wallet with bKash/Nagad.
      bankName: m === 'BANK' || m === 'CHEQUE' ? (input.bankName ?? null) : null,
      bankBranch: m === 'BANK' || m === 'CHEQUE' ? (input.bankBranch ?? null) : null,
      bankAccountNo: m === 'BANK' ? (input.bankAccountNo ?? null) : null,
      bankRoutingNo: m === 'BANK' ? (input.bankRoutingNo ?? null) : null,
      walletNo: m === 'BKASH' || m === 'NAGAD' ? (input.walletNo ?? null) : null,
    };
  }

  /** OWNER/ADMIN (PY-6): a payout account change is stamped, audited masked and flagged. */
  async updateEmployee(
    id: string,
    input: z.output<typeof employeeUpdateSchema>,
  ): Promise<PayrollEmployeeView> {
    const old = await this.db.tx.payrollEmployee.findFirst({ where: { id } });
    if (!old) throw new NotFoundException('Employee not found');
    await this.access.refuseOwn(old.userId);
    if (
      input.employeeCode !== old.employeeCode &&
      (await this.db.tx.payrollEmployee.findFirst({ where: { employeeCode: input.employeeCode } }))
    ) {
      throw apiError(409, 'CODE_TAKEN', 'This employee code is used');
    }
    const data = this.fields(input);
    const accountChanged = ACCOUNT_FIELDS.some(
      (k) => (data[k] ?? null) !== ((old as Record<string, unknown>)[k] ?? null),
    );
    // 4c: the paying fund (absent: unchanged; null: the General fund).
    const payingFundId = input.payingFundId === undefined ? old.payingFundId : input.payingFundId;
    if (payingFundId && payingFundId !== old.payingFundId) {
      await this.funds.requireSalaryFund(payingFundId);
    }
    const row = await this.db.tx.payrollEmployee.update({
      where: { id },
      data: {
        ...data,
        payingFundId,
        ...(accountChanged
          ? { accountChangedAt: this.access.now(), accountChangedById: this.access.me() }
          : {}),
      },
    });
    await this.audit.record({
      entity: 'payroll_employee',
      entityId: id,
      action: 'UPDATE',
      oldValues: {
        employeeCode: old.employeeCode,
        designationBn: old.designationBn,
        joinedOn: dateFromDb(old.joinedOn),
        leftOn: old.leftOn ? dateFromDb(old.leftOn) : null,
        payingFundId: old.payingFundId,
        ...auditable(old),
      },
      newValues: {
        employeeCode: row.employeeCode,
        designationBn: row.designationBn,
        joinedOn: dateFromDb(row.joinedOn),
        leftOn: row.leftOn ? dateFromDb(row.leftOn) : null,
        payingFundId: row.payingFundId,
        ...auditable(row),
        accountChanged,
      },
    });
    const [view] = await this.views([row]);
    return view!;
  }

  // ─────────────────────────── Structures ───────────────────────────

  /** A new version from a month (an increment, or a correction of the month: PB-3). */
  async addStructure(
    employeeId: string,
    input: z.output<typeof structureSchema>,
  ): Promise<PayrollStructureView> {
    const employee = await this.db.tx.payrollEmployee.findFirst({ where: { id: employeeId } });
    if (!employee) throw new NotFoundException('Employee not found');
    await this.access.refuseOwn(employee.userId);
    const ids = input.lines.map((l) => l.componentId);
    if (new Set(ids).size !== ids.length) {
      throw apiError(422, 'DUPLICATE_COMPONENT', 'A component appears once in a structure');
    }
    const components = await this.db.tx.payrollComponent.findMany({ where: { id: { in: ids } } });
    const byId = new Map(components.map((c) => [c.id, c]));
    for (const l of input.lines) {
      const c = byId.get(l.componentId);
      if (!c || !c.isActive)
        throw apiError(422, 'COMPONENT_UNKNOWN', 'An inactive or unknown component');
      if (c.systemKey && c.systemKey !== 'BASIC') {
        throw apiError(
          422,
          'COMPONENT_SYSTEM',
          'This component is added by the pay run, not a structure',
        );
      }
      if (c.systemKey === 'BASIC' && l.amountPaisa == null) {
        throw apiError(422, 'BASIC_AMOUNT', 'The basic is an amount');
      }
    }
    const basics = input.lines.filter((l) => byId.get(l.componentId)?.systemKey === 'BASIC');
    if (basics.length !== 1) throw apiError(422, 'BASIC_REQUIRED', 'A structure has one basic');
    const tenantId = employee.tenantId;
    const st = await this.db.tx.payrollStructure.create({
      data: {
        tenantId,
        employeeId,
        effectiveFrom: dateToDb(monthStart(input.month)),
        note: input.note ?? null,
        createdById: this.access.me(),
      },
    });
    for (const l of input.lines) {
      await this.db.tx.payrollStructureLine.create({
        data: {
          tenantId,
          structureId: st.id,
          componentId: l.componentId,
          amountPaisa: l.amountPaisa ?? null,
          basisPoints: l.basisPoints ?? null,
        },
      });
    }
    const full = await this.db.tx.payrollStructure.findFirstOrThrow({
      where: { id: st.id },
      include: { lines: { include: { component: true } } },
    });
    const view = structureView(full);
    await this.audit.record({
      entity: 'payroll_structure',
      entityId: st.id,
      action: 'CREATE',
      newValues: { employeeId, ...view } as unknown as Prisma.InputJsonValue,
    });
    return view;
  }
}
