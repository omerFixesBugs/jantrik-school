import { createHash } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  ARREARS_LOOKBACK_MONTHS,
  MAX_PAYROLL_LINE_PAISA,
  NO_STRUCTURE,
  NOTHING_TO_PAY,
  PAID_ALREADY,
  addMonths,
  arrearsDue,
  computePayslip,
  dateFromDb,
  dateToDb,
  employedIn,
  isEngineReason,
  maskAccount,
  monthOf,
  monthStart,
  netMoved,
  payslipNumber,
  payslipTooLarge,
  previewString,
  toCsv,
  type ArrearsInput,
  type ComputedPayslip,
  type createRunSchema,
  type IsoDate,
  type manualLineSchema,
  type MyPayslipSummary,
  type PayrollArrearsProposal,
  type PayrollPayslipView,
  type PayrollRounding,
  type PayrollRunFlag,
  type PayrollRunSummary,
  type PayrollRunView,
  type PayrollSheetColumn,
  type PayrollSheetView,
  type RecoveryInput,
  type StructureLineInput,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AccountsFundsReader } from '../accounts/accounts-funds-reader.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { staffNames } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { ownPay, PayrollAccess } from './payroll-access.js';
import { PayrollAdvancesService } from './payroll-advances.service.js';
import { structureInForce } from './payroll.service.js';

type RunRow = Prisma.PayrollRunGetPayload<object>;
type EmployeeRow = Prisma.PayrollEmployeeGetPayload<object>;
type LineRow = Prisma.PayrollPayslipLineGetPayload<object>;
type PayslipRow = Prisma.PayrollPayslipGetPayload<{ include: { lines: true } }>;
type StructureRow = Prisma.PayrollStructureGetPayload<{
  include: { lines: { include: { component: true } } };
}>;

/** The salary sheet CSV's status in Bangla (the screens' `payroll.slipStatus`). */
const SLIP_STATUS_BN: Record<string, string> = {
  DRAFT: 'খসড়া',
  EXCLUDED: 'বাদ',
  ISSUED: 'জারি',
  VOID: 'বাতিল',
};

/** A value as compared between a row held and one computed (dates by their instant). */
const held = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? null));

/** Whether a payslip row already holds every field computed for it. */
function sameFields(row: object, data: object): boolean {
  const r = row as Record<string, unknown>;
  return Object.entries(data).every(([k, v]) => held(r[k]) === held(v));
}

/** Whether a payslip's computed lines are the ones it holds (each field, whatever the order). */
function sameLines(lines: object[], rows: object[]): boolean {
  if (lines.length !== rows.length) return false;
  if (rows.length === 0) return true;
  const keys = Object.keys(rows[0]!).filter((k) => k !== 'tenantId');
  const key = (l: object) => keys.map((k) => held((l as Record<string, unknown>)[k])).join('|');
  const a = lines.map(key).sort();
  const b = rows.map(key).sort();
  return a.every((x, i) => x === b[i]);
}
/** The label of an arrears line when the institute has no ARREARS component. */
const ARREARS_LABEL = { labelBn: 'বকেয়া', labelEn: 'Arrears' };

/** The exclusion reasons the engine sets and lifts as it computes (never a person's choice). */
const ENGINE_REASONS: readonly (string | null)[] = [NO_STRUCTURE, PAID_ALREADY];

const notDraft = () => apiError(409, 'RUN_NOT_DRAFT', 'This run is not a draft');
const tooLarge = (employeeId: string) =>
  apiError(
    422,
    'AMOUNT_TOO_LARGE',
    'Too large for one payslip: a gross, an employer’s share or a shortfall above ৳2 crore, or a line above ৳1 crore',
    { employeeId },
  );
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const monthOfDb = (d: Date) => monthOf(dateFromDb(d));
const SOURCE_ORDER = { STRUCTURE: 0, ARREARS: 1, MANUAL: 2, ADVANCE_RECOVERY: 3 } as const;

export function lineView(l: LineRow) {
  return {
    id: l.id,
    lineNo: l.lineNo,
    kind: l.kind,
    source: l.source,
    componentId: l.componentId,
    labelBn: l.labelBn,
    labelEn: l.labelEn,
    amountPaisa: l.amountPaisa,
    wantedPaisa: l.wantedPaisa,
    basisPoints: l.basisPoints,
    reason: l.reason,
    arrearsMonth: l.arrearsPeriod ? monthOfDb(l.arrearsPeriod) : null,
  };
}

export function payslipView(p: PayslipRow, runKind: RunRow['kind']): PayrollPayslipView {
  return {
    id: p.id,
    runId: p.runId,
    runKind,
    employeeId: p.employeeId,
    month: monthOfDb(p.period),
    status: p.status,
    number: p.year !== null && p.number !== null ? payslipNumber(p.year, p.number) : null,
    grossPaisa: p.grossPaisa,
    deductionsPaisa: p.deductionsPaisa,
    employerPaisa: p.employerPaisa,
    netPaisa: p.netPaisa,
    shortfallPaisa: p.shortfallPaisa,
    daysInMonth: p.daysInMonth,
    daysPaid: p.daysPaid,
    employeeCode: p.employeeCode,
    name: p.name,
    nameBn: p.nameBn,
    designationBn: p.designationBn,
    designationEn: p.designationEn,
    payoutMethod: p.payoutMethod,
    payoutMasked: p.payoutMasked,
    excludeReason: p.excludeReason,
    issuedAt: p.issuedAt?.toISOString() ?? null,
    voidedAt: p.voidedAt?.toISOString() ?? null,
    voidReason: p.voidReason,
    fundId: p.fundId,
    fundChosen: p.fundChosen,
    lines: [...p.lines]
      .sort((a, b) => SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] || a.lineNo - b.lineNo)
      .map(lineView),
  };
}

/** What a run's draft reads once for all its people. */
interface Ctx {
  run: RunRow;
  month: string;
  rounding: PayrollRounding;
  employees: Map<string, EmployeeRow>;
  names: Map<string, { name: string; nameBn: string | null }>;
  structures: Map<string, StructureRow[]>;
  /** Live (ISSUED) payslips of the people, other runs, the lookback window up to the month. */
  issued: PayslipRow[];
  /** `employeeId|YYYY-MM`: months whose arrears were issued to the person (any run, any month). */
  arrearsIssued: Set<string>;
  arrearsComponent: { id: string; nameBn: string; nameEn: string | null } | null;
  /** 4b: a MONTHLY draft's advance recoveries by employee (PY-20). */
  recoveries: Map<string, RecoveryInput[]>;
}

const structureInput = (s: StructureRow): StructureLineInput[] =>
  [...s.lines]
    .sort((a, b) => a.component.sortOrder - b.component.sortOrder)
    .map((l) => ({
      componentId: l.componentId,
      kind: l.component.kind,
      systemKey: l.component.systemKey,
      labelBn: l.component.nameBn,
      labelEn: l.component.nameEn,
      amountPaisa: l.amountPaisa,
      basisPoints: l.basisPoints,
    }));

/**
 * Pay runs, payslips, approval, voids, the salary sheet and "my payslips" (build program item
 * 4a, docs/payroll.md). A draft is computed by the engine (`computePayslip`) and may be computed
 * again at any time; approval numbers and freezes it (the database holds both).
 *
 * Locks: the run's row FOR UPDATE first in every write to a run or its payslips (the payslip
 * triggers read it FOR SHARE), then the counter row (approval).
 */
@Injectable()
export class PayrollRunsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: PayrollAccess,
    private readonly advances: PayrollAdvancesService,
    private readonly funds: AccountsFundsReader,
  ) {}

  private async lockRun(id: string): Promise<RunRow> {
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM public.payroll_runs WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length !== 1) throw new NotFoundException('Run not found');
    return this.db.tx.payrollRun.findFirstOrThrow({ where: { id } });
  }

  private async draftRun(id: string): Promise<RunRow> {
    const run = await this.lockRun(id);
    if (run.status !== 'DRAFT') throw notDraft();
    return run;
  }

  /** A draft run's payslip, its run locked first. */
  private async draftPayslip(
    id: string,
  ): Promise<{ run: RunRow; payslip: PayslipRow; employee: EmployeeRow }> {
    const found = await this.db.tx.payrollPayslip.findFirst({
      where: { id },
      select: { runId: true },
    });
    if (!found) throw new NotFoundException('Payslip not found');
    const run = await this.draftRun(found.runId);
    const payslip = await this.db.tx.payrollPayslip.findFirstOrThrow({
      where: { id },
      include: { lines: true },
    });
    if (payslip.status !== 'DRAFT' && payslip.status !== 'EXCLUDED') throw notDraft();
    const employee = await this.db.tx.payrollEmployee.findFirstOrThrow({
      where: { id: payslip.employeeId },
    });
    return { run, payslip, employee };
  }

  // ─────────────────────────── Reading ───────────────────────────

  private summary(
    run: RunRow,
    payslips: { status: string; grossPaisa: number; netPaisa: number }[],
  ): PayrollRunSummary {
    const live = payslips.filter((p) => p.status !== 'EXCLUDED' && p.status !== 'VOID');
    return {
      id: run.id,
      kind: run.kind,
      month: monthOfDb(run.period),
      title: run.title,
      status: run.status,
      createdAt: run.createdAt.toISOString(),
      approvedAt: run.approvedAt?.toISOString() ?? null,
      cancelReason: run.cancelReason,
      payslips: live.length,
      grossPaisa: live.reduce((s, p) => s + p.grossPaisa, 0),
      netPaisa: live.reduce((s, p) => s + p.netPaisa, 0),
    };
  }

  async runs(): Promise<PayrollRunSummary[]> {
    const runs = await this.db.tx.payrollRun.findMany({
      orderBy: [{ period: 'desc' }, { createdAt: 'desc' }],
      take: 120,
    });
    const slips = await this.db.tx.payrollPayslip.findMany({
      where: { runId: { in: runs.map((r) => r.id) } },
      select: { runId: true, status: true, grossPaisa: true, netPaisa: true },
    });
    return runs.map((r) =>
      this.summary(
        r,
        slips.filter((s) => s.runId === r.id),
      ),
    );
  }

  private async context(run: RunRow, employeeIds: string[]): Promise<Ctx> {
    const month = monthOfDb(run.period);
    const settings = await this.access.settings();
    const employees = await this.db.tx.payrollEmployee.findMany({
      where: { id: { in: employeeIds } },
    });
    const structures = await this.db.tx.payrollStructure.findMany({
      where: { employeeId: { in: employeeIds } },
      include: { lines: { include: { component: true } } },
    });
    const byEmployee = new Map<string, StructureRow[]>();
    for (const s of structures)
      byEmployee.set(s.employeeId, [...(byEmployee.get(s.employeeId) ?? []), s]);
    const issued = await this.db.tx.payrollPayslip.findMany({
      where: {
        employeeId: { in: employeeIds },
        status: 'ISSUED',
        runId: { not: run.id },
        period: {
          gte: dateToDb(monthStart(addMonths(month, -ARREARS_LOOKBACK_MONTHS))),
          lte: run.period,
        },
      },
      include: { lines: true },
    });
    const arrearsLines = await this.db.tx.payrollPayslipLine.findMany({
      where: {
        source: 'ARREARS',
        payslip: { employeeId: { in: employeeIds }, status: 'ISSUED', runId: { not: run.id } },
      },
      select: { arrearsPeriod: true, payslip: { select: { employeeId: true } } },
    });
    const arrears = await this.db.tx.payrollComponent.findFirst({
      where: { systemKey: 'ARREARS' },
    });
    return {
      run,
      month,
      rounding: settings.rounding,
      employees: new Map(employees.map((e) => [e.id, e])),
      names: await staffNames(
        this.db.tx,
        employees.map((e) => e.userId),
      ),
      structures: byEmployee,
      issued,
      arrearsIssued: new Set(
        arrearsLines
          .filter((l) => l.arrearsPeriod)
          .map((l) => `${l.payslip.employeeId}|${monthOfDb(l.arrearsPeriod!)}`),
      ),
      arrearsComponent: arrears,
      recoveries:
        run.kind === 'MONTHLY' && run.status === 'DRAFT'
          ? await this.advances.recoveriesFor(employeeIds, month)
          : new Map(),
    };
  }

  /** What was paid for a month (structure lines of its live payslips, and arrears paid for it). */
  private paidFor(ctx: Ctx, employeeId: string, month: string): number | null {
    const own = ctx.issued.filter(
      (p) => p.employeeId === employeeId && monthOfDb(p.period) === month,
    );
    if (own.length === 0) return null;
    let paid = 0;
    for (const p of own) {
      for (const l of p.lines) {
        if (l.source !== 'STRUCTURE') continue;
        if (l.kind === 'EARNING') paid += l.amountPaisa;
        if (l.kind === 'DEDUCTION') paid -= l.wantedPaisa;
      }
    }
    for (const p of ctx.issued.filter((x) => x.employeeId === employeeId)) {
      for (const l of p.lines) {
        if (l.source === 'ARREARS' && l.arrearsPeriod && monthOfDb(l.arrearsPeriod) === month) {
          paid += l.amountPaisa;
        }
      }
    }
    return paid;
  }

  /**
   * Arrears due for a month: none once a month's arrears were issued to the person (they are
   * paid once, PB-37: a later correction of that month is a line by hand), else what the
   * structure in force pays less what was paid.
   */
  private arrearsFor(ctx: Ctx, e: EmployeeRow, month: string): number {
    if (ctx.arrearsIssued.has(`${e.id}|${month}`)) return 0;
    const paid = this.paidFor(ctx, e.id, month);
    if (paid === null) return 0;
    const st = structureInForce(ctx.structures.get(e.id) ?? [], month);
    if (!st) return 0;
    return arrearsDue({
      month,
      joinedOn: dateFromDb(e.joinedOn),
      leftOn: e.leftOn ? dateFromDb(e.leftOn) : null,
      rounding: ctx.rounding,
      structure: structureInput(st),
      paidPaisa: paid,
    });
  }

  /** Months a MONTHLY draft could pay arrears for (PB-4), not yet accepted on the payslip. */
  private proposalsFor(ctx: Ctx, p: PayslipRow): PayrollArrearsProposal[] {
    if (ctx.run.kind !== 'MONTHLY') return [];
    const e = ctx.employees.get(p.employeeId);
    if (!e) return [];
    const accepted = new Set(
      p.lines
        .filter((l) => l.source === 'ARREARS' && l.arrearsPeriod)
        .map((l) => monthOfDb(l.arrearsPeriod!)),
    );
    const out: PayrollArrearsProposal[] = [];
    for (let i = ARREARS_LOOKBACK_MONTHS; i >= 1; i -= 1) {
      const m = addMonths(ctx.month, -i);
      if (accepted.has(m)) continue;
      const due = this.arrearsFor(ctx, e, m);
      if (due > 0) out.push({ payslipId: p.id, employeeId: e.id, month: m, amountPaisa: due });
    }
    return out;
  }

  /** What the approver sees, hashed (PB-39): payslips, lines, where the pay goes, the flags. */
  private token(payslips: PayslipRow[], flags: PayrollRunFlag[]): string {
    return sha256(
      previewString(
        payslips.map((p) => ({
          ...p,
          lines: p.lines.map((l) => ({
            ...l,
            arrearsMonth: l.arrearsPeriod ? monthOfDb(l.arrearsPeriod) : null,
          })),
        })),
        flags,
      ),
    );
  }

  /** A run's payslips as stored, with (a draft's) arrears proposals, flags and token. */
  private async preview(run: RunRow) {
    const payslips = await this.db.tx.payrollPayslip.findMany({
      where: { runId: run.id },
      include: { lines: true },
      orderBy: { employeeCode: 'asc' },
    });
    const ctx = await this.context(
      run,
      payslips.map((p) => p.employeeId),
    );
    const draft = run.status === 'DRAFT';
    const proposals = draft ? payslips.flatMap((p) => this.proposalsFor(ctx, p)) : [];
    const flags = draft ? await this.flags(ctx, payslips, proposals) : [];
    return { payslips, ctx, proposals, flags, token: draft ? this.token(payslips, flags) : null };
  }

  async run(id: string): Promise<PayrollRunView> {
    const run = await this.db.tx.payrollRun.findFirst({ where: { id } });
    if (!run) throw new NotFoundException('Run not found');
    const { payslips, ctx, proposals, flags, token } = await this.preview(run);
    const settings = await this.access.settings();
    const me = this.access.me();
    const isOwner = await this.access.isOwner();
    const holdsMine = payslips.some(
      (p) => p.status !== 'EXCLUDED' && ctx.employees.get(p.employeeId)?.userId === me,
    );
    let approveBlocked: PayrollRunView['approveBlocked'] = null;
    if (run.status !== 'DRAFT') approveBlocked = 'NOT_DRAFT';
    else if (!(await this.access.mayApprove(settings))) approveBlocked = 'NOT_ALLOWED';
    else if (holdsMine && !isOwner) approveBlocked = 'OWN_PAYSLIP';
    else if (!payslips.some((p) => p.status === 'DRAFT' && p.grossPaisa > 0))
      approveBlocked = 'EMPTY';
    return {
      ...this.summary(run, payslips),
      payslipList: payslips.map((p) => payslipView(p, run.kind)),
      flags,
      proposals,
      previewToken: token,
      approveBlocked,
    };
  }

  /** What deserves a second look on the approval screen (PY1 → The approval screen, PY-5, PY-6). */
  private async flags(
    ctx: Ctx,
    payslips: PayslipRow[],
    proposals: PayrollArrearsProposal[],
  ): Promise<PayrollRunFlag[]> {
    const lastApproved = await this.db.tx.payrollRun.findFirst({
      where: { status: 'APPROVED', kind: 'MONTHLY', period: { lt: ctx.run.period } },
      orderBy: { period: 'desc' },
    });
    const everIssued = new Set(
      (
        await this.db.tx.payrollPayslip.findMany({
          where: {
            employeeId: { in: payslips.map((p) => p.employeeId) },
            status: { in: ['ISSUED', 'VOID'] },
          },
          select: { employeeId: true },
        })
      ).map((p) => p.employeeId),
    );
    const flags: PayrollRunFlag[] = [];
    for (const p of payslips) {
      const e = ctx.employees.get(p.employeeId);
      if (!e) continue;
      const add = (kind: PayrollRunFlag['kind'], extra: Partial<PayrollRunFlag> = {}) =>
        flags.push({ employeeId: e.id, payslipId: p.id, kind, ...extra });
      if (p.status === 'EXCLUDED') {
        add('LEFT_OUT');
        continue;
      }
      // PB-43: changed since the last approved monthly run, or (none yet) since the person was
      // put on payroll.
      const since = lastApproved?.approvedAt ?? e.createdAt;
      if (e.accountChangedAt && e.accountChangedAt > since) add('ACCOUNT_CHANGED');
      if (!everIssued.has(e.id)) add('NEW_ON_PAYROLL');
      const last = ctx.issued
        .filter((x) => x.employeeId === e.id && x.period < ctx.run.period)
        .sort((a, b) => b.period.getTime() - a.period.getTime())[0];
      if (last && netMoved(last.netPaisa, p.netPaisa))
        add('NET_MOVED', { previousNetPaisa: last.netPaisa });
      // The structure this payslip was computed from (PB-43), not the one in force now.
      const st = p.structureId
        ? (ctx.structures.get(e.id) ?? []).find((x) => x.id === p.structureId)
        : undefined;
      if (st && monthOfDb(st.effectiveFrom) === ctx.month) add('NEW_STRUCTURE');
      const manual = p.lines.filter((l) => l.source === 'MANUAL');
      if (manual.length > 0) add('MANUAL_LINES');
      if (proposals.some((x) => x.payslipId === p.id)) add('ARREARS_PENDING');
      if (p.shortfallPaisa > 0) add('SHORTFALL');
      // 4c: a fund chosen on this payslip rather than the person's own.
      if (p.fundChosen) add('FUND_CHOSEN');
      // PY-5: an OWNER's own changes to their own pay.
      if (st?.createdById === e.userId || manual.some((l) => l.createdById === e.userId)) {
        add('OWN_PAYSLIP');
      }
    }
    return flags;
  }

  // ─────────────────────────── Drafts ───────────────────────────

  async create(input: z.output<typeof createRunSchema>): Promise<PayrollRunView> {
    const today = await this.access.today();
    if (input.month > addMonths(monthOf(today), 1)) {
      throw apiError(
        422,
        'MONTH_TOO_LATE',
        'A run is for this month, next month or an earlier one',
      );
    }
    const tenantId = (await this.db.tx.tenant.findFirstOrThrow({ select: { id: true } })).id;
    const period = dateToDb(monthStart(input.month));
    if (input.kind === 'MONTHLY') {
      const live = await this.db.tx.payrollRun.findFirst({
        where: { kind: 'MONTHLY', period, status: { in: ['DRAFT', 'APPROVED'] } },
      });
      if (live)
        throw apiError(409, 'RUN_EXISTS', 'This month has a monthly run', { runId: live.id });
    }
    let employeeIds: string[] = [];
    if (input.kind === 'SUPPLEMENTARY') {
      const chosen = await this.db.tx.payrollEmployee.findMany({
        where: { id: { in: input.employeeIds ?? [] } },
      });
      if (chosen.length !== new Set(input.employeeIds).size)
        throw new NotFoundException('Employee not found');
      // PY-5: a supplementary run never names the person preparing it (an OWNER may).
      for (const e of chosen) await this.access.refuseOwn(e.userId);
      for (const e of chosen) {
        if (
          !employedIn(input.month, dateFromDb(e.joinedOn), e.leftOn ? dateFromDb(e.leftOn) : null)
        ) {
          throw apiError(422, 'NOT_EMPLOYED', 'Not employed in that month', { employeeId: e.id });
        }
      }
      employeeIds = chosen.map((e) => e.id);
    }
    const run = await this.db.tx.payrollRun.create({
      data: {
        tenantId,
        kind: input.kind,
        period,
        title: input.title ?? null,
        createdById: this.access.me(),
      },
    });
    await this.audit.record({
      entity: 'payroll_run',
      entityId: run.id,
      action: 'CREATE',
      newValues: { kind: run.kind, month: input.month, title: run.title, employeeIds },
    });
    await this.compute(run, employeeIds);
    return this.run(run.id);
  }

  async recompute(id: string): Promise<PayrollRunView> {
    const run = await this.draftRun(id);
    await this.compute(run);
    await this.audit.record({
      entity: 'payroll_run',
      entityId: id,
      action: 'UPDATE',
      newValues: { recomputed: true },
    });
    return this.run(id);
  }

  async cancel(id: string, reason: string): Promise<PayrollRunView> {
    await this.draftRun(id);
    await this.db.tx.payrollRun.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancelledAt: this.access.now(),
        cancelledById: this.access.me(),
        cancelReason: reason,
      },
    });
    await this.audit.record({
      entity: 'payroll_run',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'DRAFT' },
      newValues: { status: 'CANCELLED', reason },
    });
    return this.run(id);
  }

  /**
   * (Re)compute a draft: every person employed that month (MONTHLY) or the people chosen
   * (SUPPLEMENTARY), or only `onlyEmployee`. Payslip rows are kept with their manual lines,
   * accepted arrears months and exclusions; every computed line is written again. A MONTHLY
   * draft drops the payslips of people no longer employed that month.
   */
  private async compute(
    run: RunRow,
    newEmployees: string[] = [],
    onlyEmployee?: string,
  ): Promise<void> {
    const month = monthOfDb(run.period);
    const existing = await this.db.tx.payrollPayslip.findMany({
      where: { runId: run.id, ...(onlyEmployee ? { employeeId: onlyEmployee } : {}) },
      include: { lines: true },
    });
    let employeeIds: string[];
    if (onlyEmployee) employeeIds = [onlyEmployee];
    else if (run.kind === 'MONTHLY') {
      const all = await this.db.tx.payrollEmployee.findMany();
      employeeIds = all
        .filter((e) =>
          employedIn(month, dateFromDb(e.joinedOn), e.leftOn ? dateFromDb(e.leftOn) : null),
        )
        .map((e) => e.id);
    } else {
      employeeIds = [...new Set([...existing.map((p) => p.employeeId), ...newEmployees])];
    }
    const ctx = await this.context(run, [
      ...new Set([...employeeIds, ...existing.map((p) => p.employeeId)]),
    ]);
    const keep = new Set(employeeIds);
    for (const p of existing) {
      if (keep.has(p.employeeId)) continue;
      // No longer employed that month: the draft payslip goes, with its lines (audited).
      await this.db.tx.payrollPayslipLine.deleteMany({ where: { payslipId: p.id } });
      await this.db.tx.payrollPayslip.delete({ where: { id: p.id } });
      await this.audit.record({
        entity: 'payroll_payslip',
        entityId: p.id,
        action: 'DELETE',
        oldValues: { employeeId: p.employeeId, reason: 'NOT_EMPLOYED' },
      });
    }
    for (const employeeId of employeeIds) {
      const e = ctx.employees.get(employeeId);
      if (!e) continue;
      await this.writePayslip(ctx, e, existing.find((p) => p.employeeId === employeeId) ?? null);
    }
    await this.db.tx.payrollRun.update({
      where: { id: run.id },
      data: { computedAt: this.access.now() },
    });
  }

  private async writePayslip(ctx: Ctx, e: EmployeeRow, existing: PayslipRow | null): Promise<void> {
    const joinedOn: IsoDate = dateFromDb(e.joinedOn);
    const leftOn: IsoDate | null = e.leftOn ? dateFromDb(e.leftOn) : null;
    // A month's structure pay is paid once a person, whatever the run (PB-5, PB-36): none here
    // when another run issued it (the database checks it at approval).
    const paidAlready = ctx.issued.some(
      (p) => p.employeeId === e.id && monthOfDb(p.period) === ctx.month && p.structureId !== null,
    );
    const st = paidAlready ? null : structureInForce(ctx.structures.get(e.id) ?? [], ctx.month);
    const manualRows = (existing?.lines ?? [])
      .filter((l) => l.source === 'MANUAL')
      .sort((a, b) => a.lineNo - b.lineNo);
    const acceptedMonths = (existing?.lines ?? [])
      .filter((l) => l.source === 'ARREARS' && l.arrearsPeriod)
      .map((l) => monthOfDb(l.arrearsPeriod!));
    const arrears: ArrearsInput[] = [];
    for (const m of acceptedMonths) {
      const due = this.arrearsFor(ctx, e, m);
      if (due > 0) {
        arrears.push({
          month: m,
          componentId: ctx.arrearsComponent?.id ?? null,
          labelBn: ctx.arrearsComponent?.nameBn ?? ARREARS_LABEL.labelBn,
          labelEn: ctx.arrearsComponent?.nameEn ?? ARREARS_LABEL.labelEn,
          amountPaisa: due,
        });
      }
    }
    const computed: ComputedPayslip = computePayslip({
      month: ctx.month,
      joinedOn,
      leftOn,
      rounding: ctx.rounding,
      structure: st ? structureInput(st) : [],
      manual: manualRows.map((l) => ({
        kind: l.kind as 'EARNING' | 'DEDUCTION',
        labelBn: l.labelBn,
        labelEn: l.labelEn,
        amountPaisa: l.wantedPaisa,
        reason: l.reason ?? '',
        id: l.id,
        createdById: l.createdById ?? undefined,
      })),
      arrears,
      // 4b: a person with pay this month repays their advances (capped by the net, PY-21).
      recoveries: st ? (ctx.recoveries.get(e.id) ?? []) : [],
    });
    if (payslipTooLarge(computed)) throw tooLarge(e.id);
    const nothing = !st && manualRows.length === 0 && arrears.length === 0;
    let status: 'DRAFT' | 'EXCLUDED' = 'DRAFT';
    let excludeReason: string | null = null;
    if (existing?.status === 'EXCLUDED' && !ENGINE_REASONS.includes(existing.excludeReason)) {
      status = 'EXCLUDED';
      excludeReason = existing.excludeReason;
    } else if (nothing && ctx.run.kind === 'MONTHLY') {
      status = 'EXCLUDED';
      excludeReason = paidAlready ? PAID_ALREADY : NO_STRUCTURE;
    }
    const names = ctx.names.get(e.userId);
    const account = e.payoutMethod === 'BANK' ? e.bankAccountNo : e.walletNo;
    const data = {
      status,
      excludeReason,
      grossPaisa: computed.grossPaisa,
      deductionsPaisa: computed.deductionsPaisa,
      employerPaisa: computed.employerPaisa,
      netPaisa: computed.netPaisa,
      shortfallPaisa: computed.shortfallPaisa,
      daysInMonth: computed.daysInMonth,
      daysPaid: computed.daysPaid,
      structureId: st?.id ?? null,
      employeeCode: e.employeeCode,
      name: names?.name ?? '',
      nameBn: names?.nameBn ?? null,
      designationBn: e.designationBn,
      designationEn: e.designationEn,
      payoutMethod: e.payoutMethod,
      payoutMasked:
        e.payoutMethod === 'BANK' || e.payoutMethod === 'BKASH' || e.payoutMethod === 'NAGAD'
          ? maskAccount(account)
          : null,
      // 4c: a fund chosen on the draft stays; otherwise the person's own (null: General).
      fundId: existing?.fundChosen ? existing.fundId : e.payingFundId,
      fundChosen: existing?.fundChosen ?? false,
    };
    // The computed lines numbered around the lines by hand, which keep theirs.
    const used = new Set(manualRows.map((l) => l.lineNo));
    let next = 1;
    const rows: Omit<Prisma.PayrollPayslipLineCreateManyInput, 'payslipId'>[] = [];
    for (const c of computed.lines.filter((l) => l.source !== 'MANUAL')) {
      while (used.has(next)) next += 1;
      used.add(next);
      rows.push({
        tenantId: e.tenantId,
        lineNo: next,
        kind: c.kind,
        source: c.source,
        componentId: c.componentId,
        labelBn: c.labelBn,
        labelEn: c.labelEn,
        amountPaisa: c.amountPaisa,
        wantedPaisa: c.wantedPaisa,
        basisPoints: c.basisPoints,
        arrearsPeriod: c.arrearsMonth ? dateToDb(monthStart(c.arrearsMonth)) : null,
        advanceId: c.advanceId,
      });
    }
    // A payslip computed to what it holds already is not written again, and the computed lines go
    // in one insert (review round 2 of #81: an approval computes every payslip again inside the
    // request's 15 s).
    let payslipId: string;
    let linesHeld = false;
    if (existing) {
      payslipId = existing.id;
      linesHeld = sameLines(
        existing.lines.filter((l) => l.source !== 'MANUAL'),
        rows,
      );
      if (!linesHeld) {
        await this.db.tx.payrollPayslipLine.deleteMany({
          where: { payslipId, source: { not: 'MANUAL' } },
        });
      }
      if (!sameFields(existing, data)) {
        await this.db.tx.payrollPayslip.update({ where: { id: payslipId }, data });
      }
    } else {
      payslipId = (
        await this.db.tx.payrollPayslip.create({
          data: {
            tenantId: e.tenantId,
            runId: ctx.run.id,
            employeeId: e.id,
            period: ctx.run.period,
            ...data,
          },
        })
      ).id;
    }
    // Manual lines stay; one whose capped amount moved keeps its row and only its amount moves
    // (PB-41: the database lets nothing else of a line change, and a cut only to net 0).
    for (const c of computed.lines.filter((l) => l.source === 'MANUAL')) {
      const row = manualRows.find((l) => l.id === c.manualId);
      if (!row || row.amountPaisa === c.amountPaisa) continue;
      await this.db.tx.payrollPayslipLine.update({
        where: { id: row.id },
        data: { amountPaisa: c.amountPaisa },
      });
    }
    if (!linesHeld && rows.length > 0) {
      await this.db.tx.payrollPayslipLine.createMany({
        data: rows.map((r) => ({ ...r, payslipId })),
      });
    }
  }

  async addManualLine(
    payslipId: string,
    input: z.output<typeof manualLineSchema>,
  ): Promise<PayrollRunView> {
    const { run, payslip, employee } = await this.draftPayslip(payslipId);
    await this.access.refuseOwn(employee.userId);
    const lineNo = Math.max(0, ...payslip.lines.map((l) => l.lineNo)) + 1;
    if (lineNo > 200) throw apiError(422, 'TOO_MANY_LINES', 'A payslip has at most 200 lines');
    const line = await this.db.tx.payrollPayslipLine.create({
      data: {
        tenantId: payslip.tenantId,
        payslipId,
        lineNo,
        kind: input.kind,
        source: 'MANUAL',
        labelBn: input.labelBn,
        labelEn: input.labelEn ?? null,
        amountPaisa: input.amountPaisa,
        wantedPaisa: input.amountPaisa,
        reason: input.reason,
        createdById: this.access.me(),
      },
    });
    await this.audit.record({
      entity: 'payroll_payslip_line',
      entityId: line.id,
      action: 'CREATE',
      newValues: {
        payslipId,
        employeeId: employee.id,
        kind: input.kind,
        labelBn: input.labelBn,
        amountPaisa: input.amountPaisa,
        reason: input.reason,
      },
    });
    await this.compute(run, [], employee.id);
    return this.run(run.id);
  }

  /** Remove a manual line or an accepted arrears month from a draft payslip. */
  async removeLine(payslipId: string, lineId: string): Promise<PayrollRunView> {
    const { run, payslip, employee } = await this.draftPayslip(payslipId);
    const line = payslip.lines.find((l) => l.id === lineId);
    if (!line || (line.source !== 'MANUAL' && line.source !== 'ARREARS')) {
      throw new NotFoundException('Line not found');
    }
    await this.access.refuseOwn(employee.userId);
    await this.db.tx.payrollPayslipLine.delete({ where: { id: lineId } });
    await this.audit.record({
      entity: 'payroll_payslip_line',
      entityId: lineId,
      action: 'DELETE',
      oldValues: lineView(line) as unknown as Prisma.InputJsonValue,
    });
    await this.compute(run, [], employee.id);
    return this.run(run.id);
  }

  async acceptArrears(payslipId: string, month: string): Promise<PayrollRunView> {
    const { run, payslip, employee } = await this.draftPayslip(payslipId);
    await this.access.refuseOwn(employee.userId);
    const ctx = await this.context(run, [employee.id]);
    const proposal = this.proposalsFor(ctx, payslip).find((p) => p.month === month);
    if (!proposal) throw apiError(409, 'NO_ARREARS', 'Nothing is due for that month');
    if (proposal.amountPaisa > MAX_PAYROLL_LINE_PAISA) throw tooLarge(employee.id);
    const lineNo = Math.max(0, ...payslip.lines.map((l) => l.lineNo)) + 1;
    const line = await this.db.tx.payrollPayslipLine.create({
      data: {
        tenantId: payslip.tenantId,
        payslipId,
        lineNo,
        kind: 'EARNING',
        source: 'ARREARS',
        componentId: ctx.arrearsComponent?.id ?? null,
        labelBn: ctx.arrearsComponent?.nameBn ?? ARREARS_LABEL.labelBn,
        labelEn: ctx.arrearsComponent?.nameEn ?? ARREARS_LABEL.labelEn,
        amountPaisa: proposal.amountPaisa,
        wantedPaisa: proposal.amountPaisa,
        arrearsPeriod: dateToDb(monthStart(month)),
      },
    });
    await this.audit.record({
      entity: 'payroll_payslip_line',
      entityId: line.id,
      action: 'CREATE',
      newValues: {
        payslipId,
        employeeId: employee.id,
        arrearsMonth: month,
        amountPaisa: proposal.amountPaisa,
      },
    });
    await this.compute(run, [], employee.id);
    return this.run(run.id);
  }

  /**
   * 4c: the fund in the books that pays a draft payslip: one that may pay salaries (open; "pays
   * salaries" on, or unrestricted and holding no donation fund's money), or null (or the person's
   * own fund) for the person's own. Audited; flagged on the approval screen (FUND_CHOSEN); frozen
   * once issued (the database).
   */
  async setFund(payslipId: string, fundId: string | null): Promise<PayrollRunView> {
    const { run, payslip, employee } = await this.draftPayslip(payslipId);
    await this.access.refuseOwn(employee.userId);
    if (fundId) await this.funds.requireSalaryFund(fundId);
    // The person's own fund chosen is "the person's own" (review round 1 of #84): never flagged.
    const own =
      fundId === null ||
      fundId === employee.payingFundId ||
      (employee.payingFundId === null && (await this.funds.isGeneral(fundId)));
    const data = own
      ? { fundId: employee.payingFundId, fundChosen: false }
      : { fundId, fundChosen: true };
    await this.db.tx.payrollPayslip.update({ where: { id: payslipId }, data });
    await this.audit.record({
      entity: 'payroll_payslip',
      entityId: payslipId,
      action: 'UPDATE',
      oldValues: { fundId: payslip.fundId, fundChosen: payslip.fundChosen },
      newValues: data,
    });
    return this.run(run.id);
  }

  /**
   * Leave a draft payslip out with a person's reason, or bring it back (`null`). A typed reason is
   * never one of the engine's (review round 2 of #81: the engine lifts its own as it computes, and
   * the database's own-pay rule passes them): 422 `RESERVED_REASON`.
   */
  async exclude(payslipId: string, reason: string | null): Promise<PayrollRunView> {
    if (reason !== null && isEngineReason(reason)) {
      throw apiError(
        422,
        'RESERVED_REASON',
        'That reason is the system’s own; write why in your own words',
      );
    }
    const { run, payslip, employee } = await this.draftPayslip(payslipId);
    await this.access.refuseOwn(employee.userId);
    await this.db.tx.payrollPayslip.update({
      where: { id: payslipId },
      data: reason
        ? { status: 'EXCLUDED', excludeReason: reason }
        : { status: 'DRAFT', excludeReason: null },
    });
    await this.audit.record({
      entity: 'payroll_payslip',
      entityId: payslipId,
      action: 'UPDATE',
      oldValues: { status: payslip.status, excludeReason: payslip.excludeReason },
      newValues: { status: reason ? 'EXCLUDED' : 'DRAFT', excludeReason: reason },
    });
    if (!reason) await this.compute(run, [], employee.id);
    return this.run(run.id);
  }

  // ─────────────────────────── Approval and voids ───────────────────────────

  /** The institute's approval lock: approvals, and payslip voids, one at a time (PB-35, PB-76). */
  private async lockApprovals(): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended('payroll-approve:' || app_current_tenant_id()::text, 0))`;
  }

  /**
   * Approve (PY-4, PY-16, PY-17, PB-35): one approval at a time in the institute; the run locked,
   * still a draft, the approver allowed; the draft computed again from today's inputs (a month or
   * its arrears issued by another run meanwhile, a structure, a person, a leaving day, a payout
   * account) and refused (409 RUN_CHANGED) unless it is still what the approver saw; the approver
   * holding no payslip of their own (an OWNER may); every draft payslip with pay numbered from
   * the counter in employee-code order and issued; one with nothing to pay left out; the run
   * approved. The database checks the numbers, the approver and each month paid once at commit.
   */
  async approve(id: string, previewToken: string): Promise<PayrollRunView> {
    // A second approval waits here, then computes its draft from the first one's payslips.
    await this.lockApprovals();
    const run = await this.draftRun(id);
    const settings = await this.access.settings();
    if (!(await this.access.mayApprove(settings))) {
      throw apiError(403, 'APPROVER_ONLY', 'Only the owner approves pay runs');
    }
    await this.compute(run);
    const { payslips, token } = await this.preview(run);
    const me = this.access.me();
    const mine = await this.db.tx.payrollEmployee.findFirst({ where: { userId: me } });
    if (
      mine &&
      payslips.some((p) => p.employeeId === mine.id && p.status !== 'EXCLUDED') &&
      !(await this.access.isOwner())
    ) {
      throw ownPay();
    }
    if (token !== previewToken) {
      // Nothing is kept (the request rolls back): the screen computes the draft again and shows it.
      throw apiError(
        409,
        'RUN_CHANGED',
        'The run or what it is computed from changed since you looked; compute it again and check it',
      );
    }
    const toIssue = payslips.filter((p) => p.status === 'DRAFT' && p.grossPaisa > 0);
    if (toIssue.length === 0) throw apiError(422, 'RUN_EMPTY', 'Nothing to approve in this run');
    // 4b: every recovery still fits its advance (a repayment or a void since: compute again).
    const recoveryLines = toIssue.flatMap((p) => p.lines.filter((l) => l.advanceId !== null));
    await this.advances.checkRecoveries(recoveryLines);
    const year = Number((await this.access.today()).slice(0, 4));
    const now = this.access.now();
    for (const p of payslips.filter((x) => x.status === 'DRAFT' && x.grossPaisa === 0)) {
      await this.db.tx.payrollPayslip.update({
        where: { id: p.id },
        data: { status: 'EXCLUDED', excludeReason: NOTHING_TO_PAY },
      });
    }
    for (const p of toIssue) {
      const [row] = await this.db.tx.$queryRaw<{ seq: number }[]>`
        INSERT INTO public.payroll_number_counters (id, tenant_id, series, year, next_value, updated_at)
        VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), 'PAYSLIP', ${year}, 2, now())
        ON CONFLICT (tenant_id, series, year)
          DO UPDATE SET next_value = payroll_number_counters.next_value + 1, updated_at = now()
        RETURNING next_value - 1 AS seq`;
      await this.db.tx.payrollPayslip.update({
        where: { id: p.id },
        data: { status: 'ISSUED', year, number: row!.seq, issuedAt: now },
      });
    }
    await this.db.tx.payrollRun.update({
      where: { id },
      data: { status: 'APPROVED', approvedById: me, approvedAt: now },
    });
    await this.advances.sync(recoveryLines.map((l) => l.advanceId));
    await this.audit.record({
      entity: 'payroll_run',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: run.status },
      newValues: {
        status: 'APPROVED',
        issued: toIssue.length,
        netPaisa: toIssue.reduce((s, p) => s + p.netPaisa, 0),
      },
    });
    return this.run(id);
  }

  /** OWNER (PY-16): an issued payslip voided with a reason; its number stays used. */
  async voidPayslip(id: string, reason: string): Promise<PayrollPayslipView> {
    if (!(await this.access.isOwner()))
      throw apiError(403, 'OWNER_ONLY', 'Only the owner voids a payslip');
    // One at a time with approvals (review round 2 of #82, PB-76): an approval in flight could pay
    // arrears for the month being voided (its check below would not see them yet).
    await this.lockApprovals();
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM public.payroll_payslips WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length !== 1) throw new NotFoundException('Payslip not found');
    const p = await this.db.tx.payrollPayslip.findFirstOrThrow({
      where: { id },
      include: { lines: true },
    });
    if (p.status === 'VOID') throw apiError(409, 'ALREADY_VOID', 'This payslip is void already');
    if (p.status !== 'ISSUED')
      throw apiError(409, 'NOT_ISSUED', 'Only an issued payslip is voided');
    // A month whose arrears a later payslip paid: voided and paid again at the new structure, its
    // arrears would be paid twice; that payslip is voided first (review round 2 of #81; the
    // database refuses the month's pay again at commit, PAYROLL_ARREARS_PAID).
    if (p.structureId !== null) {
      const later = await this.db.tx.payrollPayslipLine.findFirst({
        where: {
          source: 'ARREARS',
          arrearsPeriod: p.period,
          payslip: { employeeId: p.employeeId, status: 'ISSUED' },
        },
        select: { payslip: { select: { year: true, number: true } } },
      });
      if (later) {
        throw apiError(
          409,
          'ARREARS_PAID_LATER',
          'This month’s arrears were paid on a later payslip; void that payslip first',
          {
            payslipNumber:
              later.payslip.year !== null && later.payslip.number !== null
                ? payslipNumber(later.payslip.year, later.payslip.number)
                : null,
          },
        );
      }
    }
    await this.beforeVoid(p);
    const row = await this.db.tx.payrollPayslip.update({
      where: { id },
      data: {
        status: 'VOID',
        voidedAt: this.access.now(),
        voidedById: this.access.me(),
        voidReason: reason,
      },
      include: { lines: true, run: true },
    });
    await this.audit.record({
      entity: 'payroll_payslip',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: 'ISSUED' },
      newValues: { status: 'VOID', reason, netPaisa: p.netPaisa },
    });
    // 4b: its recoveries no longer count; a settled advance is ACTIVE again.
    await this.advances.sync(p.lines.map((l) => l.advanceId));
    return payslipView(row, row.run.kind);
  }

  /** 4b: a payslip with a live payout is voided only after its payouts (the database agrees). */
  protected async beforeVoid(p: PayslipRow): Promise<void> {
    const live = await this.db.tx.payrollPayout.count({
      where: { payslipId: p.id, status: 'ACTIVE' },
    });
    if (live > 0)
      throw apiError(409, 'PAYSLIP_PAID', 'This payslip is paid; void its payouts first');
  }

  async payslip(id: string): Promise<PayrollPayslipView> {
    const p = await this.db.tx.payrollPayslip.findFirst({
      where: { id },
      include: { lines: true, run: true },
    });
    if (!p) throw new NotFoundException('Payslip not found');
    return payslipView(p, p.run.kind);
  }

  // ─────────────────────────── The salary sheet ───────────────────────────

  async sheet(id: string): Promise<PayrollSheetView> {
    const run = await this.db.tx.payrollRun.findFirst({ where: { id } });
    if (!run) throw new NotFoundException('Run not found');
    const payslips = await this.db.tx.payrollPayslip.findMany({
      where: { runId: id, status: { not: 'EXCLUDED' } },
      include: { lines: true },
      orderBy: { employeeCode: 'asc' },
    });
    const components = await this.db.tx.payrollComponent.findMany();
    const order = new Map(components.map((c) => [c.id, c.sortOrder]));
    const columns = new Map<string, PayrollSheetColumn & { order: number }>();
    const keyOf = (l: LineRow) => {
      if (l.source === 'MANUAL') return `MANUAL_${l.kind}`;
      return l.componentId ?? `${l.source}_${l.kind}`;
    };
    for (const p of payslips) {
      for (const l of p.lines) {
        const key = keyOf(l);
        if (columns.has(key)) continue;
        const kindOrder = l.kind === 'EARNING' ? 0 : l.kind === 'DEDUCTION' ? 20_000 : 40_000;
        columns.set(key, {
          key,
          kind: l.kind,
          labelBn:
            l.source === 'MANUAL'
              ? l.kind === 'EARNING'
                ? 'অন্যান্য ভাতা'
                : 'অন্যান্য কর্তন'
              : l.labelBn,
          labelEn:
            l.source === 'MANUAL'
              ? l.kind === 'EARNING'
                ? 'Other earnings'
                : 'Other deductions'
              : l.labelEn,
          order:
            kindOrder +
            (l.source === 'MANUAL' ? 15_000 : (order.get(l.componentId ?? '') ?? 10_000)),
        });
      }
    }
    const cols = [...columns.values()].sort((a, b) => a.order - b.order);
    const rows = payslips.map((p) => {
      const amounts: Record<string, number> = {};
      for (const l of p.lines) amounts[keyOf(l)] = (amounts[keyOf(l)] ?? 0) + l.amountPaisa;
      return {
        payslipId: p.id,
        number: p.year !== null && p.number !== null ? payslipNumber(p.year, p.number) : null,
        status: p.status,
        employeeCode: p.employeeCode,
        name: p.name,
        nameBn: p.nameBn,
        designationBn: p.designationBn,
        designationEn: p.designationEn,
        payoutMethod: p.payoutMethod,
        amounts,
        grossPaisa: p.grossPaisa,
        deductionsPaisa: p.deductionsPaisa,
        netPaisa: p.netPaisa,
      };
    });
    const live = rows.filter((r) => r.status !== 'VOID');
    const totals = {
      amounts: {} as Record<string, number>,
      grossPaisa: 0,
      deductionsPaisa: 0,
      netPaisa: 0,
    };
    for (const r of live) {
      for (const [k, v] of Object.entries(r.amounts))
        totals.amounts[k] = (totals.amounts[k] ?? 0) + v;
      totals.grossPaisa += r.grossPaisa;
      totals.deductionsPaisa += r.deductionsPaisa;
      totals.netPaisa += r.netPaisa;
    }
    return {
      run: this.summary(run, payslips),
      columns: cols.map(({ order: _o, ...c }) => c),
      rows,
      totals,
    };
  }

  /** The sheet as CSV (UTF-8 with BOM, ASCII digits, taka with two decimals, formula-safe). */
  async sheetCsv(id: string, locale: 'bn' | 'en'): Promise<{ filename: string; csv: string }> {
    const s = await this.sheet(id);
    const bn = locale === 'bn';
    const taka = (p: number) => (p / 100).toFixed(2);
    const label = (c: PayrollSheetColumn) => (bn ? c.labelBn : (c.labelEn ?? c.labelBn));
    return {
      filename: `salary-sheet-${s.run.month}.csv`,
      csv: toCsv([
        [
          bn ? 'কোড' : 'Code',
          bn ? 'নাম' : 'Name',
          bn ? 'পদবি' : 'Designation',
          bn ? 'স্লিপ' : 'Payslip',
          ...s.columns.map(label),
          bn ? 'মোট আয়' : 'Gross',
          bn ? 'মোট কর্তন' : 'Deductions',
          bn ? 'নিট' : 'Net',
          bn ? 'অবস্থা' : 'Status',
        ],
        ...s.rows.map((r) => [
          r.employeeCode,
          bn ? (r.nameBn ?? r.name) : r.name,
          bn ? r.designationBn : (r.designationEn ?? r.designationBn),
          r.number ?? '',
          ...s.columns.map((c) => taka(r.amounts[c.key] ?? 0)),
          taka(r.grossPaisa),
          taka(r.deductionsPaisa),
          taka(r.netPaisa),
          bn ? (SLIP_STATUS_BN[r.status] ?? r.status) : r.status,
        ]),
        [
          bn ? 'মোট' : 'Total',
          '',
          '',
          '',
          ...s.columns.map((c) => taka(s.totals.amounts[c.key] ?? 0)),
          taka(s.totals.grossPaisa),
          taka(s.totals.deductionsPaisa),
          taka(s.totals.netPaisa),
          '',
        ],
      ]),
    };
  }

  // ─────────────────────────── My payslips (PY-3) ───────────────────────────

  private async myEmployee() {
    return this.db.tx.payrollEmployee.findFirst({ where: { userId: this.access.me() } });
  }

  /** Only the caller's own ISSUED or VOID payslips; drafts never. */
  async myPayslips(): Promise<MyPayslipSummary[]> {
    const e = await this.myEmployee();
    if (!e) return [];
    const rows = await this.db.tx.payrollPayslip.findMany({
      where: { employeeId: e.id, status: { in: ['ISSUED', 'VOID'] } },
      include: { run: true },
      orderBy: [{ period: 'desc' }, { issuedAt: 'desc' }],
    });
    return rows.map((p) => ({
      id: p.id,
      month: monthOfDb(p.period),
      number: p.year !== null && p.number !== null ? payslipNumber(p.year, p.number) : null,
      status: p.status,
      netPaisa: p.netPaisa,
      runKind: p.run.kind,
    }));
  }

  /** Another person's payslip, or a draft, is 404 (never 403: nothing is confirmed). */
  async myPayslip(id: string): Promise<PayrollPayslipView> {
    const e = await this.myEmployee();
    const p = e
      ? await this.db.tx.payrollPayslip.findFirst({
          where: { id, employeeId: e.id, status: { in: ['ISSUED', 'VOID'] } },
          include: { lines: true, run: true },
        })
      : null;
    if (!p) throw new NotFoundException('Payslip not found');
    return payslipView(p, p.run.kind);
  }
}
