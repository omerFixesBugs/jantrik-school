import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  ADMISSION_LEAD_LIMITS,
  ADMISSION_LEAD_LIVE_STAGES,
  ADMISSION_LEAD_STAGE_LABELS,
  STAFF_ROLE_VALUES,
  addDays,
  conversionPercent,
  dateFromDb,
  dateToDb,
  emptyStageCounts,
  followUpRange,
  formatBdPhone,
  isLiveLeadStage,
  leadStageProblem,
  nameKey,
  normalizeBdPhone,
  stageAfterContact,
  toAsciiDigits,
  toCsv,
  todayAt,
  wallClockToUtc,
  type AdmissionLeadContact,
  type AdmissionLeadConverted,
  type AdmissionLeadCounselor,
  type AdmissionLeadDetail,
  type AdmissionLeadFollowUps,
  type AdmissionLeadFollowUpsQuery,
  type AdmissionLeadListItem,
  type AdmissionLeadProgress,
  type AdmissionLeadReport,
  type AdmissionLeadReportQuery,
  type AdmissionLeadReportRow,
  type AdmissionLeadStage,
  type AdmissionLeadsPage,
  type AdmissionLeadsQuery,
  type CreateAdmissionLead,
  type IsoDate,
  type PersonRef,
  type StaffAdmissionApplication,
  type UpdateAdmissionLead,
} from '@jantrik/shared';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { Clock } from '../../common/clock.js';
import { RequestContext } from '../../common/request-context.js';
import { staffNames, staffRef } from '../../staff/staff.module.js';
import { Db } from '../../tenancy/db.service.js';
import { TenantAccessService } from '../../tenancy/tenant-access.service.js';
import { AdmissionApplicationsService } from '../applications.service.js';
import { AdmissionLeadSourcesService } from './lead-sources.service.js';

/** Each follow-up group's rows at most (the page says when there are more). */
const FOLLOW_UPS_LIMIT = 200;
/** A lead's timeline: its newest activities at most (the page says when there are more). */
const ACTIVITIES_LIMIT = 200;
/** A contact logged a little ahead of the server's clock (a phone's clock) still counts as now. */
const CLOCK_SKEW_MS = 5 * 60_000;

const NAMED = { id: true, nameBn: true, nameEn: true } as const;

const LIST_SELECT = {
  id: true,
  childName: true,
  guardianName: true,
  phone: true,
  stage: true,
  nextFollowUpOn: true,
  counselorUserId: true,
  lastContactAt: true,
  createdAt: true,
  applicationId: true,
  classLevel: { select: NAMED },
  cycle: { select: NAMED },
  source: { select: NAMED },
} satisfies Prisma.AdmissionLeadSelect;

type ListRow = Prisma.AdmissionLeadGetPayload<{ select: typeof LIST_SELECT }>;
type Names = Awaited<ReturnType<typeof staffNames>>;

/** Who is asking: OWNER/ADMIN see and manage every lead; anyone else only their own (P2-3.8). */
interface Caller {
  userId: string;
  isAdmin: boolean;
}

/**
 * The admission CRM (phase 2 item 3, docs/admission.md → Leads): enquiries before an application,
 * their counselors, contacts, stages and follow-ups, and the conversion into an application through
 * the walk-in path (AdmissionApplicationsService.create, unchanged). OWNER/ADMIN manage every lead;
 * a counselor reads and follows up the leads assigned to them only (another's is 404). Every write
 * is audited; the timeline is append-only.
 */
@Injectable()
export class AdmissionLeadsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
    private readonly clock: Clock,
    private readonly access: TenantAccessService,
    private readonly sources: AdmissionLeadSourcesService,
    private readonly applications: AdmissionApplicationsService,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  private async caller(): Promise<Caller> {
    const p = this.context.requirePrincipal();
    const roles = await this.access.getRoles(p.tenantId!, p.userId);
    return { userId: p.userId, isAdmin: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  private async today(): Promise<IsoDate> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return todayAt(t.timezone, this.clock.now());
  }

  /** A non-admin sees only the leads assigned to them. */
  private scope(c: Caller): Prisma.AdmissionLeadWhereInput {
    return c.isAdmin ? {} : { counselorUserId: c.userId };
  }

  // ─────────────────────────── Reading ───────────────────────────

  async list(q: AdmissionLeadsQuery): Promise<AdmissionLeadsPage> {
    const c = await this.caller();
    const today = await this.today();
    const where = this.where(q, c, today);
    const order: Prisma.AdmissionLeadOrderByWithRelationInput[] =
      q.followUp && q.followUp !== 'none'
        ? [{ nextFollowUpOn: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }]
        : [{ createdAt: 'desc' }, { id: 'desc' }];
    const [rows, total] = await Promise.all([
      this.db.tx.admissionLead.findMany({
        where,
        orderBy: order,
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: LIST_SELECT,
      }),
      this.db.tx.admissionLead.count({ where }),
    ]);
    const names = await this.names(rows.map((r) => r.counselorUserId));
    return {
      items: rows.map((r) => listItem(r, names)),
      page: q.page,
      pageSize: q.pageSize,
      total,
      today,
    };
  }

  /** Today's and overdue follow-ups: the counselor's own; OWNER/ADMIN everyone's or one's. */
  async followUps(q: AdmissionLeadFollowUpsQuery): Promise<AdmissionLeadFollowUps> {
    const c = await this.caller();
    const today = await this.today();
    const who: Prisma.AdmissionLeadWhereInput = !c.isAdmin
      ? { counselorUserId: c.userId }
      : q.counselorId === 'none'
        ? { counselorUserId: null }
        : q.counselorId
          ? { counselorUserId: q.counselorId }
          : {};
    const live = { stage: { in: [...ADMISSION_LEAD_LIVE_STAGES] }, ...who };
    const rows = (dates: Prisma.DateTimeNullableFilter<'AdmissionLead'>) =>
      this.db.tx.admissionLead.findMany({
        where: { ...live, nextFollowUpOn: dates },
        orderBy: [{ nextFollowUpOn: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take: FOLLOW_UPS_LIMIT,
        select: LIST_SELECT,
      });
    const [overdue, dueToday, withoutDate] = await Promise.all([
      rows({ lt: dateToDb(today) }),
      rows({ equals: dateToDb(today) }),
      this.db.tx.admissionLead.count({ where: { ...live, nextFollowUpOn: null } }),
    ]);
    const names = await this.names([...overdue, ...dueToday].map((r) => r.counselorUserId));
    return {
      today,
      overdue: overdue.map((r) => listItem(r, names)),
      dueToday: dueToday.map((r) => listItem(r, names)),
      withoutDate,
    };
  }

  async detail(id: string): Promise<AdmissionLeadDetail> {
    const c = await this.caller();
    const lead = await this.db.tx.admissionLead.findFirst({
      where: { id, ...this.scope(c) },
      select: {
        ...LIST_SELECT,
        note: true,
        lostReason: true,
        appliedAt: true,
        createdById: true,
        updatedAt: true,
        application: { select: { id: true, applicationNo: true, status: true } },
        _count: { select: { activities: true } },
        activities: {
          orderBy: [{ at: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          take: ACTIVITIES_LIMIT,
          select: {
            id: true,
            kind: true,
            at: true,
            byUserId: true,
            note: true,
            stageBefore: true,
            stageAfter: true,
            nextFollowUpOn: true,
          },
        },
      },
    });
    if (!lead) throw new NotFoundException('Lead not found');
    const names = await this.names([
      lead.counselorUserId,
      lead.createdById,
      ...lead.activities.map((a) => a.byUserId),
    ]);
    return {
      ...listItem(lead, names),
      note: lead.note,
      lostReason: lead.lostReason,
      application: lead.application,
      appliedAt: lead.appliedAt?.toISOString() ?? null,
      createdBy: staffRef(names, lead.createdById),
      activities: lead.activities.map((a) => ({
        id: a.id,
        kind: a.kind,
        at: a.at.toISOString(),
        by: staffRef(names, a.byUserId),
        note: a.note,
        stageBefore: a.stageBefore,
        stageAfter: a.stageAfter,
        nextFollowUpOn: a.nextFollowUpOn ? dateFromDb(a.nextFollowUpOn) : null,
      })),
      activitiesTotal: lead._count.activities,
      updatedAt: lead.updatedAt.toISOString(),
      canManage: c.isAdmin,
      today: await this.today(),
    };
  }

  /** People who may be a counselor: an ACTIVE staff role here and a staff profile (P2-3.8). */
  async counselors(): Promise<AdmissionLeadCounselor[]> {
    const tx = this.db.tx;
    const members = await tx.membership.findMany({
      where: { status: 'ACTIVE', role: { in: [...STAFF_ROLE_VALUES] } },
      select: { userId: true },
    });
    const ids = [...new Set(members.map((m) => m.userId))];
    if (ids.length === 0) return [];
    const profiles = await tx.staffProfile.findMany({
      where: { userId: { in: ids } },
      select: { userId: true, name: true, nameBn: true },
    });
    return profiles
      .map((p) => ({ userId: p.userId, name: p.name, nameBn: p.nameBn }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  }

  /** Leads made from `from` to `to` (the institute's days), per source and stage (P2-3.9). */
  async report(q: AdmissionLeadReportQuery): Promise<AdmissionLeadReport> {
    const tx = this.db.tx;
    const tenant = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const today = todayAt(tenant.timezone, this.clock.now());
    // A missing end is filled in (to: today, or `from` if later; from: the 30 days up to `to`),
    // then the range is held to 366 days as when both are given (review of #163, N1).
    const to = q.to ?? (q.from && q.from > today ? q.from : today);
    const from = q.from ?? addDays(to, -29);
    if (to > addDays(from, ADMISSION_LEAD_LIMITS.reportDays - 1)) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Validation failed',
        errors: [{ path: 'from', message: `At most ${ADMISSION_LEAD_LIMITS.reportDays} days` }],
      });
    }
    const created = {
      gte: wallClockToUtc(`${from} 00:00:00`, tenant.timezone),
      lt: wallClockToUtc(`${addDays(to, 1)} 00:00:00`, tenant.timezone),
    };
    const [groups, sources] = await Promise.all([
      tx.admissionLead.groupBy({
        by: ['sourceId', 'stage'],
        where: { createdAt: created },
        _count: { _all: true },
      }),
      tx.admissionLeadSource.findMany({
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: { ...NAMED, isActive: true },
      }),
    ]);
    const bySource = new Map<string, AdmissionLeadReportRow>();
    const byStage = emptyStageCounts();
    let total = 0;
    for (const g of groups) {
      const source = sources.find((s) => s.id === g.sourceId);
      if (!source) continue;
      const row = bySource.get(g.sourceId) ?? {
        source,
        total: 0,
        byStage: emptyStageCounts(),
        conversionPercent: null,
      };
      row.total += g._count._all;
      row.byStage[g.stage] += g._count._all;
      byStage[g.stage] += g._count._all;
      total += g._count._all;
      bySource.set(g.sourceId, row);
    }
    // Every source that is on (zero rows too, so the office sees what brought nothing), and any
    // turned-off source that brought leads in the range.
    const rows = sources
      .filter((s) => s.isActive || bySource.has(s.id))
      .map(
        (s) =>
          bySource.get(s.id) ?? {
            source: s,
            total: 0,
            byStage: emptyStageCounts(),
            conversionPercent: null,
          },
      )
      .map((r) => ({ ...r, conversionPercent: conversionPercent(r.byStage.APPLIED, r.total) }));
    return {
      from,
      to,
      rows,
      total,
      byStage,
      conversionPercent: conversionPercent(byStage.APPLIED, total),
    };
  }

  /**
   * The list as CSV (OWNER/ADMIN): UTF-8 with a BOM, ASCII digits for dates and phones, the stage
   * by name. The oldest `csvRows` at most; `truncated` when the filter matched more.
   */
  async csv(
    q: AdmissionLeadsQuery,
    locale: 'bn' | 'en',
  ): Promise<{ text: string; truncated: boolean }> {
    const c = await this.caller();
    const tx = this.db.tx;
    const tenant = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    const today = todayAt(tenant.timezone, this.clock.now());
    const rows = await tx.admissionLead.findMany({
      where: this.where(q, c, today),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: ADMISSION_LEAD_LIMITS.csvRows + 1,
      select: { ...LIST_SELECT, note: true, lostReason: true },
    });
    const truncated = rows.length > ADMISSION_LEAD_LIMITS.csvRows;
    if (truncated) rows.length = ADMISSION_LEAD_LIMITS.csvRows;
    const names = await this.names(rows.map((r) => r.counselorUserId));
    const at = new Intl.DateTimeFormat('en-CA', {
      timeZone: tenant.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const when = (d: Date | null) => (d ? at.format(d).replace(',', '') : '');
    const pick = (n: { nameBn: string; nameEn: string | null }) =>
      locale === 'bn' ? n.nameBn : (n.nameEn ?? n.nameBn);
    const person = (id: string | null) => {
      if (!id) return '';
      const n = names.get(id);
      return n ? (locale === 'bn' ? (n.nameBn ?? n.name) : n.name) : '';
    };
    const header =
      locale === 'bn'
        ? [
            'তৈরি',
            'শিক্ষার্থী',
            'অভিভাবক',
            'মোবাইল',
            'শ্রেণি',
            'উৎস',
            'ধাপ',
            'পরের ফলো-আপ',
            'কাউন্সেলর',
            'শেষ যোগাযোগ',
            'বাদ পড়ার কারণ',
            'নোট',
          ]
        : [
            'Created',
            'Child',
            'Guardian',
            'Phone',
            'Class',
            'Source',
            'Stage',
            'Next follow-up',
            'Counselor',
            'Last contact',
            'Lost reason',
            'Note',
          ];
    const text = toCsv([
      header,
      ...rows.map((r) => [
        when(r.createdAt),
        r.childName,
        r.guardianName,
        formatBdPhone(r.phone),
        pick(r.classLevel),
        pick(r.source),
        ADMISSION_LEAD_STAGE_LABELS[r.stage][locale],
        r.nextFollowUpOn ? dateFromDb(r.nextFollowUpOn) : '',
        person(r.counselorUserId),
        when(r.lastContactAt),
        r.lostReason,
        r.note,
      ]),
    ]);
    return { text, truncated };
  }

  // ─────────────────────────── Writing ───────────────────────────

  /** A new lead (OWNER/ADMIN, P2-3.1); the same phone and child as a live lead is 409 (P2-3.6). */
  async create(input: CreateAdmissionLead): Promise<AdmissionLeadDetail> {
    const tx = this.db.tx;
    const me = this.context.requirePrincipal().userId;
    await this.checkClassAndCycle(input.classLevelId, input.cycleId);
    await this.sources.requireActive(input.sourceId);
    if (input.counselorUserId) await this.assertCounselor(input.counselorUserId);
    if (input.nextFollowUpOn) this.checkFollowUp(input.nextFollowUpOn, await this.today());
    const key = leadNameKey(input.childName);
    await this.checkDuplicate(input.phone, key, null, true);
    const lead = await tx.admissionLead.create({
      data: {
        tenantId: this.tenantId,
        childName: input.childName,
        nameKey: key,
        guardianName: input.guardianName,
        phone: input.phone,
        classLevelId: input.classLevelId,
        cycleId: input.cycleId,
        sourceId: input.sourceId,
        counselorUserId: input.counselorUserId,
        nextFollowUpOn: input.nextFollowUpOn ? dateToDb(input.nextFollowUpOn) : null,
        note: input.note,
        createdById: me,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'admission_lead',
      entityId: lead.id,
      action: 'CREATE',
      newValues: { ...input, stage: 'NEW' },
    });
    return this.detail(lead.id);
  }

  /** The details and the counselor (OWNER/ADMIN). A closed (APPLIED) lead no longer changes. */
  async update(id: string, input: UpdateAdmissionLead): Promise<AdmissionLeadDetail> {
    const tx = this.db.tx;
    const old = await this.lockLead(id, { userId: '', isAdmin: true });
    if (old.stage === 'APPLIED') throw leadApplied(old.applicationId);
    assertFresh(old.updatedAt, input.updatedAt);
    const { updatedAt: _seen, ...given } = input as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    const was: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(given)) {
      if (value === undefined) continue;
      const before = (old as Record<string, unknown>)[key] ?? null;
      if (value === before) continue;
      next[key] = value;
      was[key] = before;
    }
    if (Object.keys(next).length === 0) return this.detail(id);
    if ('classLevelId' in next || 'cycleId' in next) {
      await this.checkClassAndCycle(
        (next['classLevelId'] as string | undefined) ?? old.classLevelId,
        'cycleId' in next ? (next['cycleId'] as string | null) : old.cycleId,
      );
    }
    if ('sourceId' in next) await this.sources.requireActive(next['sourceId'] as string);
    if (next['counselorUserId']) await this.assertCounselor(next['counselorUserId'] as string);
    const key = 'childName' in next ? leadNameKey(next['childName'] as string) : old.nameKey;
    const phone = (next['phone'] as string | undefined) ?? old.phone;
    if (isLiveLeadStage(old.stage) && (key !== old.nameKey || phone !== old.phone)) {
      await this.checkDuplicate(phone, key, id, true);
    }
    await tx.admissionLead.update({
      where: { id },
      data: { ...next, nameKey: key } as Prisma.AdmissionLeadUncheckedUpdateInput,
      select: { id: true },
    });
    await this.audit.record({
      entity: 'admission_lead',
      entityId: id,
      action: 'UPDATE',
      oldValues: was as Prisma.InputJsonValue,
      newValues: next as Prisma.InputJsonValue,
    });
    return this.detail(id);
  }

  /**
   * A contact (P2-3.4): its own timeline row; the lead takes the stage it leaves (as chosen, else
   * the automatic one) and its next follow-up (none when omitted).
   */
  async addContact(id: string, input: AdmissionLeadContact): Promise<AdmissionLeadDetail> {
    const c = await this.caller();
    const old = await this.lockLead(id, c);
    if (old.stage === 'APPLIED') throw leadApplied(c.isAdmin ? old.applicationId : null);
    const now = this.clock.now();
    const at = input.at ? new Date(input.at) : now;
    const earliest = now.getTime() - ADMISSION_LEAD_LIMITS.backdateDays * 86_400_000;
    if (at.getTime() > now.getTime() + CLOCK_SKEW_MS || at.getTime() < earliest) {
      throw apiError(422, 'CONTACT_TIME', 'A contact is logged within the last 30 days', {
        field: 'at',
        days: ADMISSION_LEAD_LIMITS.backdateDays,
      });
    }
    const stage = stageAfterContact(old.stage, input.kind, input.stage);
    // Staying lost keeps the earlier reason; a new loss brings its own (the schema asks for it).
    const lostReason =
      stage !== 'LOST' ? null : input.stage === 'LOST' ? input.lostReason : old.lostReason;
    this.checkStage(old.stage, stage, lostReason);
    const followUp = await this.followUpFor(stage, input.nextFollowUpOn, old.nextFollowUpOn);
    if (old.stage === 'LOST' && isLiveLeadStage(stage)) {
      await this.checkDuplicate(old.phone, old.nameKey, id, c.isAdmin);
    }
    const lastContactAt = old.lastContactAt && old.lastContactAt > at ? old.lastContactAt : at;
    await this.write(old, {
      kind: input.kind,
      at,
      note: input.note,
      stage,
      lostReason,
      followUp,
      lastContactAt,
    });
    return this.detail(id);
  }

  /** The stage or the follow-up set by hand (P2-3.3, P2-3.5): a CHANGE row on the timeline. */
  async progress(id: string, input: AdmissionLeadProgress): Promise<AdmissionLeadDetail> {
    const c = await this.caller();
    const old = await this.lockLead(id, c);
    if (old.stage === 'APPLIED') throw leadApplied(c.isAdmin ? old.applicationId : null);
    assertFresh(old.updatedAt, input.updatedAt);
    const stage = input.stage ?? old.stage;
    const lostReason =
      stage !== 'LOST' ? null : input.stage === 'LOST' ? input.lostReason : old.lostReason;
    this.checkStage(old.stage, stage, lostReason);
    const keep = old.nextFollowUpOn ? dateFromDb(old.nextFollowUpOn) : null;
    const followUp =
      input.nextFollowUpOn === undefined
        ? stage === 'LOST'
          ? null
          : keep
        : await this.followUpFor(stage, input.nextFollowUpOn, old.nextFollowUpOn);
    if (stage === old.stage && lostReason === old.lostReason && followUp === keep) {
      return this.detail(id);
    }
    if (old.stage === 'LOST' && isLiveLeadStage(stage)) {
      await this.checkDuplicate(old.phone, old.nameKey, id, c.isAdmin);
    }
    await this.write(old, {
      kind: 'CHANGE',
      at: this.clock.now(),
      note: stage === 'LOST' && lostReason !== old.lostReason ? lostReason : null,
      stage,
      lostReason,
      followUp,
      lastContactAt: old.lastContactAt,
    });
    return this.detail(id);
  }

  /**
   * Converts a lead into an application (OWNER/ADMIN, P2-3.7): for an OPEN cycle's open class of
   * the lead's class (and of its cycle, when it names one). The application is made by the walk-in
   * path, unchanged (its duplicate check, phone cap, numbering and audit), in this transaction;
   * then the lead is APPLIED with the link. The lead's row lock and the unique link make it one
   * lead, one application.
   */
  async convert(id: string, input: StaffAdmissionApplication): Promise<AdmissionLeadConverted> {
    const tx = this.db.tx;
    const old = await this.lockLead(id, { userId: '', isAdmin: true });
    if (old.stage === 'APPLIED') throw leadApplied(old.applicationId);
    const ref = await tx.admissionCycleClass.findUnique({
      where: { id: input.cycleClassId },
      select: { cycleId: true },
    });
    if (!ref) throw new NotFoundException('Admission class not found');
    // The cycle's lock (shared) before it is read: a status change that commits first is seen.
    await this.applications.shareCycleLock(ref.cycleId);
    const cc = await tx.admissionCycleClass.findUniqueOrThrow({
      where: { id: input.cycleClassId },
      select: {
        cycleId: true,
        classLevelId: true,
        isOpen: true,
        cycle: { select: { status: true } },
      },
    });
    if (old.cycleId && cc.cycleId !== old.cycleId) {
      throw apiError(422, 'LEAD_CYCLE_MISMATCH', "The class is not in the lead's cycle", {
        field: 'cycleClassId',
      });
    }
    if (cc.classLevelId !== old.classLevelId) {
      throw apiError(
        422,
        'LEAD_CLASS_MISMATCH',
        'The cycle class is not the class the lead asked about',
        {
          field: 'cycleClassId',
        },
      );
    }
    if (cc.cycle.status !== 'OPEN') {
      throw apiError(409, 'CYCLE_NOT_OPEN', 'The admission cycle is not open', {
        field: 'cycleClassId',
      });
    }
    if (!cc.isOpen) {
      throw apiError(409, 'CLASS_CLOSED', 'This class takes no applications now', {
        field: 'cycleClassId',
      });
    }
    const application = await this.applications.create(input);
    const now = this.clock.now();
    await tx.admissionLead.update({
      where: { id },
      data: {
        stage: 'APPLIED',
        applicationId: application.id,
        appliedAt: now,
        lostReason: null,
        nextFollowUpOn: null,
      },
      select: { id: true },
    });
    await tx.admissionLeadActivity.create({
      data: {
        tenantId: this.tenantId,
        leadId: id,
        kind: 'CONVERTED',
        at: now,
        byUserId: this.context.requirePrincipal().userId,
        note: null,
        stageBefore: old.stage,
        stageAfter: 'APPLIED',
        nextFollowUpOn: null,
      },
    });
    await this.audit.record({
      entity: 'admission_lead',
      entityId: id,
      action: 'UPDATE',
      oldValues: { stage: old.stage },
      newValues: {
        stage: 'APPLIED',
        applicationId: application.id,
        applicationNo: application.applicationNo,
      },
    });
    return {
      lead: await this.detail(id),
      application: { id: application.id, applicationNo: application.applicationNo },
    };
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /**
   * The lead's row, locked for this transaction; another counselor's lead (or another
   * institute's) is "not found".
   */
  private async lockLead(id: string, c: Caller) {
    await this.db.tx
      .$queryRaw`SELECT id FROM public.admission_leads WHERE id = ${id}::uuid FOR UPDATE`;
    const lead = await this.db.tx.admissionLead.findFirst({ where: { id, ...this.scope(c) } });
    if (!lead) throw new NotFoundException('Lead not found');
    return lead;
  }

  /** Writes a contact or a change: the lead's new state, its timeline row and the audit entry. */
  private async write(
    old: {
      id: string;
      stage: AdmissionLeadStage;
      nextFollowUpOn: Date | null;
      lostReason: string | null;
    },
    w: {
      kind: 'CALL' | 'VISIT' | 'MESSAGE' | 'OTHER' | 'CHANGE';
      at: Date;
      note: string | null;
      stage: AdmissionLeadStage;
      lostReason: string | null;
      followUp: IsoDate | null;
      lastContactAt: Date | null;
    },
  ): Promise<void> {
    const tx = this.db.tx;
    const followUp = w.followUp ? dateToDb(w.followUp) : null;
    await tx.admissionLead.update({
      where: { id: old.id },
      data: {
        stage: w.stage,
        lostReason: w.lostReason,
        nextFollowUpOn: followUp,
        lastContactAt: w.lastContactAt,
      },
      select: { id: true },
    });
    const activity = await tx.admissionLeadActivity.create({
      data: {
        tenantId: this.tenantId,
        leadId: old.id,
        kind: w.kind,
        at: w.at,
        byUserId: this.context.requirePrincipal().userId,
        note: w.note,
        stageBefore: old.stage,
        stageAfter: w.stage,
        nextFollowUpOn: followUp,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'admission_lead',
      entityId: old.id,
      action: 'UPDATE',
      oldValues: {
        stage: old.stage,
        lostReason: old.lostReason,
        nextFollowUpOn: old.nextFollowUpOn ? dateFromDb(old.nextFollowUpOn) : null,
      },
      newValues: {
        activityId: activity.id,
        kind: w.kind,
        stage: w.stage,
        lostReason: w.lostReason,
        nextFollowUpOn: w.followUp,
      },
    });
  }

  private checkStage(from: AdmissionLeadStage, to: AdmissionLeadStage, reason: string | null) {
    const problem = leadStageProblem(from, to, reason);
    if (problem === 'LEAD_APPLIED') throw leadApplied(null);
    if (problem === 'APPLIED_BY_CONVERT') {
      throw apiError(422, 'APPLIED_BY_CONVERT', 'A lead becomes APPLIED only by converting it', {
        field: 'stage',
      });
    }
    if (problem === 'LOST_REASON_REQUIRED') {
      throw apiError(422, 'LOST_REASON_REQUIRED', 'A lost lead needs a reason', {
        field: 'lostReason',
      });
    }
  }

  /**
   * A follow-up for a lead left in `stage`: none for a lost one; else a new or changed date is
   * today or later. The lead's own date sent back unchanged stays, even once it has passed: an
   * overdue lead still changes stage (review of #163, S1).
   */
  private async followUpFor(
    stage: AdmissionLeadStage,
    date: IsoDate | null,
    current: Date | null,
  ): Promise<IsoDate | null> {
    if (date === null) return null;
    if (!isLiveLeadStage(stage)) {
      throw apiError(422, 'FOLLOW_UP_CLOSED', 'A lost lead has no follow-up', {
        field: 'nextFollowUpOn',
      });
    }
    if (current && date === dateFromDb(current)) return date;
    this.checkFollowUp(date, await this.today());
    return date;
  }

  private checkFollowUp(date: IsoDate, today: IsoDate): void {
    if (date < today) {
      throw apiError(422, 'FOLLOW_UP_PAST', 'A follow-up is today or later', {
        field: 'nextFollowUpOn',
      });
    }
    if (date > addDays(today, ADMISSION_LEAD_LIMITS.followUpDays)) {
      throw apiError(422, 'FOLLOW_UP_TOO_FAR', 'A follow-up is at most a year ahead', {
        field: 'nextFollowUpOn',
      });
    }
  }

  /**
   * Holds the institute's lock for this phone until the transaction ends, then refuses the same
   * child (name key) on the same phone as a live lead (P2-3.6): 409 with its id (for OWNER/ADMIN;
   * a counselor may not open another's lead). The partial unique index backs it up.
   */
  private async checkDuplicate(
    phone: string,
    key: string,
    exceptId: string | null,
    showId: boolean,
  ): Promise<void> {
    const tx = this.db.tx;
    const lock = `admission-lead:${this.tenantId}:${phone}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const same = await tx.admissionLead.findFirst({
      where: {
        phone,
        nameKey: key,
        stage: { in: [...ADMISSION_LEAD_LIVE_STAGES] },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (same) {
      throw apiError(409, 'LEAD_DUPLICATE', 'This child already has an open lead on this phone', {
        ...(showId ? { leadId: same.id } : {}),
      });
    }
  }

  /** A counselor is an ACTIVE staff member here with a staff profile (P2-3.8; users are global). */
  private async assertCounselor(userId: string): Promise<void> {
    const tx = this.db.tx;
    const [member, profile] = await Promise.all([
      tx.membership.findFirst({
        where: { userId, status: 'ACTIVE', role: { in: [...STAFF_ROLE_VALUES] } },
        select: { id: true },
      }),
      tx.staffProfile.findUnique({
        where: { tenantId_userId: { tenantId: this.tenantId, userId } },
        select: { id: true },
      }),
    ]);
    if (!member || !profile) {
      throw apiError(422, 'COUNSELOR_NOT_STAFF', 'The counselor must be active staff here', {
        field: 'counselorUserId',
      });
    }
  }

  /**
   * The class level is this institute's; a cycle, when named, is too and admits that class (a
   * cycle class for it, any group): else 422 CYCLE_CLASS_MISMATCH (review of #163, S3).
   */
  private async checkClassAndCycle(classLevelId: string, cycleId: string | null): Promise<void> {
    const tx = this.db.tx;
    const level = await tx.classLevel.findUnique({
      where: { id: classLevelId },
      select: { id: true },
    });
    if (!level) throw new NotFoundException('Class not found');
    if (cycleId) {
      const cycle = await tx.admissionCycle.findUnique({
        where: { id: cycleId },
        select: { id: true },
      });
      if (!cycle) throw new NotFoundException('Admission cycle not found');
      const admits = await tx.admissionCycleClass.findFirst({
        where: { cycleId, classLevelId },
        select: { id: true },
      });
      if (!admits) {
        throw apiError(
          422,
          'CYCLE_CLASS_MISMATCH',
          'This admission cycle does not admit that class',
          {
            field: 'cycleId',
          },
        );
      }
    }
  }

  private where(q: AdmissionLeadsQuery, c: Caller, today: IsoDate): Prisma.AdmissionLeadWhereInput {
    const and: Prisma.AdmissionLeadWhereInput[] = [this.scope(c)];
    if (q.stage) and.push({ stage: q.stage });
    if (q.sourceId) and.push({ sourceId: q.sourceId });
    if (q.classLevelId) and.push({ classLevelId: q.classLevelId });
    if (c.isAdmin && q.counselorId) {
      and.push({ counselorUserId: q.counselorId === 'none' ? null : q.counselorId });
    }
    if (q.followUp) {
      const range = followUpRange(q.followUp, today);
      const live = { stage: { in: [...ADMISSION_LEAD_LIVE_STAGES] } };
      and.push(
        range === 'none'
          ? { ...live, nextFollowUpOn: null }
          : {
              ...live,
              nextFollowUpOn: {
                ...(range.from ? { gte: dateToDb(range.from) } : {}),
                ...(range.to ? { lte: dateToDb(range.to) } : { not: null }),
              },
            },
      );
    }
    if (q.q) {
      const term = q.q;
      const ascii = toAsciiDigits(term).replace(/[\s-]/g, '');
      const phone = normalizeBdPhone(term);
      const or: Prisma.AdmissionLeadWhereInput[] = [
        { childName: { contains: term, mode: 'insensitive' } },
        { guardianName: { contains: term, mode: 'insensitive' } },
      ];
      if (phone) or.push({ phone });
      else if (/^[0-9]{4,}$/.test(ascii)) or.push({ phone: { contains: ascii.replace(/^0/, '') } });
      and.push({ OR: or });
    }
    return { AND: and };
  }

  private names(ids: (string | null)[]): Promise<Names> {
    return staffNames(this.db.tx, [...new Set(ids.filter((x): x is string => x !== null))]);
  }
}

/**
 * The child's duplicate key. Lower case can be longer than the name ('İ' is 'i' and a combining
 * dot), so a key past the column's limit is the caller's 422, not the database's CHECK.
 */
function leadNameKey(childName: string): string {
  const key = nameKey(childName);
  if ([...key].length > ADMISSION_LEAD_LIMITS.name)
    throw apiError(422, 'NAME_TOO_LONG', 'The child’s name is too long once folded for matching', {
      field: 'childName',
    });
  return key;
}

/**
 * A write from the copy the client last read (review of #163, S2): another person's change made
 * meanwhile (the row is locked first) answers 409 STALE instead of being undone.
 */
function assertFresh(current: Date, seen: string): void {
  if (current.getTime() !== new Date(seen).getTime()) {
    throw apiError(409, 'STALE', 'Someone changed this lead meanwhile: reload and try again');
  }
}

function leadApplied(applicationId: string | null) {
  return apiError(409, 'LEAD_APPLIED', 'This lead is already an application', {
    ...(applicationId ? { applicationId } : {}),
  });
}

function listItem(r: ListRow, names: Names): AdmissionLeadListItem {
  const counselor: PersonRef | null = r.counselorUserId ? staffRef(names, r.counselorUserId) : null;
  return {
    id: r.id,
    childName: r.childName,
    guardianName: r.guardianName,
    phone: r.phone,
    classLevel: r.classLevel,
    cycle: r.cycle,
    source: r.source,
    stage: r.stage,
    nextFollowUpOn: r.nextFollowUpOn ? dateFromDb(r.nextFollowUpOn) : null,
    counselor,
    lastContactAt: r.lastContactAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    applicationId: r.applicationId,
  };
}
