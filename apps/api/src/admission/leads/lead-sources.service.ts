import { Injectable, NotFoundException } from '@nestjs/common';
import {
  ADMISSION_LEAD_LIMITS,
  DEFAULT_ADMISSION_LEAD_SOURCES,
  type AdmissionLeadSourceView,
  type CreateAdmissionLeadSource,
  type UpdateAdmissionLeadSource,
} from '@jantrik/shared';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { RequestContext } from '../../common/request-context.js';
import { Db } from '../../tenancy/db.service.js';

const SELECT = { id: true, nameBn: true, nameEn: true, sortOrder: true, isActive: true } as const;

/**
 * Where an institute's leads come from (phase 2 item 3, P2-3.2): its own list, which OWNER/ADMIN
 * add to, rename, reorder and turn off; never deleted, so a lead keeps its source. At its first use
 * (no row at all) the defaults are added, as the comment bank's are; a read-only institute is read,
 * never written. Every write takes the institute's source lock.
 */
@Injectable()
export class AdmissionLeadSourcesService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  async list(): Promise<AdmissionLeadSourceView[]> {
    const tx = this.db.tx;
    if ((await tx.admissionLeadSource.count()) === 0) {
      const tenant = await tx.tenant.findFirstOrThrow({ select: { status: true } });
      if (tenant.status !== 'ARCHIVED') {
        await this.lock();
        await this.seedIfEmpty();
      }
    }
    return this.all();
  }

  async create(value: CreateAdmissionLeadSource): Promise<AdmissionLeadSourceView[]> {
    const tx = this.db.tx;
    await this.lock();
    await this.seedIfEmpty();
    const rows = await tx.admissionLeadSource.findMany({
      select: { nameBn: true, sortOrder: true },
    });
    if (rows.length >= ADMISSION_LEAD_LIMITS.sources) {
      throw apiError(409, 'SOURCES_FULL', 'The list has the most sources it holds', {
        max: ADMISSION_LEAD_LIMITS.sources,
      });
    }
    if (rows.some((r) => r.nameBn === value.nameBn)) {
      throw apiError(409, 'DUPLICATE', 'The list already has this source', { field: 'nameBn' });
    }
    const row = await tx.admissionLeadSource.create({
      data: {
        tenantId: this.tenantId,
        nameBn: value.nameBn,
        nameEn: value.nameEn,
        sortOrder: Math.max(-1, ...rows.map((r) => r.sortOrder)) + 1,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'admission_lead_source',
      entityId: row.id,
      action: 'CREATE',
      newValues: { nameBn: value.nameBn, nameEn: value.nameEn },
    });
    return this.all();
  }

  async update(id: string, value: UpdateAdmissionLeadSource): Promise<AdmissionLeadSourceView[]> {
    const tx = this.db.tx;
    await this.lock();
    const before = await tx.admissionLeadSource.findUnique({ where: { id }, select: SELECT });
    if (!before) throw new NotFoundException('Source not found');
    if (value.nameBn !== undefined && value.nameBn !== before.nameBn) {
      const taken = await tx.admissionLeadSource.findFirst({
        where: { nameBn: value.nameBn, id: { not: id } },
        select: { id: true },
      });
      if (taken) {
        throw apiError(409, 'DUPLICATE', 'The list already has this source', { field: 'nameBn' });
      }
    }
    const data = {
      ...(value.nameBn === undefined ? {} : { nameBn: value.nameBn }),
      ...(value.nameEn === undefined ? {} : { nameEn: value.nameEn }),
      ...(value.isActive === undefined ? {} : { isActive: value.isActive }),
    };
    if (Object.keys(data).length === 0) return this.all();
    const after = await tx.admissionLeadSource.update({ where: { id }, data, select: SELECT });
    await this.audit.record({
      entity: 'admission_lead_source',
      entityId: id,
      action: 'UPDATE',
      oldValues: { nameBn: before.nameBn, nameEn: before.nameEn, isActive: before.isActive },
      newValues: { nameBn: after.nameBn, nameEn: after.nameEn, isActive: after.isActive },
    });
    return this.all();
  }

  /** Every source once, in the new order. */
  async order(ids: string[]): Promise<AdmissionLeadSourceView[]> {
    const tx = this.db.tx;
    await this.lock();
    const rows = await tx.admissionLeadSource.findMany({ select: { id: true, sortOrder: true } });
    const known = new Set(rows.map((r) => r.id));
    if (rows.length !== ids.length || ids.some((x) => !known.has(x))) {
      throw apiError(422, 'ORDER_MISMATCH', 'The order must list each source once');
    }
    const was = new Map(rows.map((r) => [r.id, r.sortOrder]));
    for (const [i, id] of ids.entries()) {
      if (was.get(id) !== i) {
        await tx.admissionLeadSource.update({ where: { id }, data: { sortOrder: i } });
      }
    }
    await this.audit.record({
      entity: 'admission_lead_source',
      entityId: this.tenantId,
      action: 'UPDATE',
      newValues: { order: ids },
    });
    return this.all();
  }

  /** A source a lead may be given: this institute's (404) and turned on (422). */
  async requireActive(id: string): Promise<void> {
    const row = await this.db.tx.admissionLeadSource.findUnique({
      where: { id },
      select: { isActive: true },
    });
    if (!row) throw new NotFoundException('Source not found');
    if (!row.isActive) {
      throw apiError(422, 'SOURCE_OFF', 'This source is turned off', { field: 'sourceId' });
    }
  }

  // ─────────────────────────── Helpers ───────────────────────────

  private async lock(): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`admission-lead-sources:${this.tenantId}`}, 0))`;
  }

  /** The defaults, once: only while the list has no row at all (call under the lock). */
  private async seedIfEmpty(): Promise<void> {
    const tx = this.db.tx;
    if ((await tx.admissionLeadSource.count()) > 0) return;
    const tenantId = this.tenantId;
    const data = DEFAULT_ADMISSION_LEAD_SOURCES.map((s, sortOrder) => ({
      tenantId,
      nameBn: s.nameBn,
      nameEn: s.nameEn,
      sortOrder,
    }));
    await tx.admissionLeadSource.createMany({ data });
    await this.audit.record({
      entity: 'admission_lead_source',
      entityId: tenantId,
      action: 'CREATE',
      newValues: { defaults: data.length },
    });
  }

  private all(): Promise<AdmissionLeadSourceView[]> {
    return this.db.tx.admissionLeadSource.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: SELECT,
    });
  }
}
