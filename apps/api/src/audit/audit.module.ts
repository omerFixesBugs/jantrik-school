import { Global, Injectable, InternalServerErrorException, Logger, Module } from '@nestjs/common';
import type { AuditEntity, Prisma } from '@jantrik/db';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';

export interface AuditEntry {
  /**
   * Table-like name of what changed, e.g. 'attendance_session'. Only a classified one
   * (AUDIT_ENTITIES): it decides how long the entry is kept (7 or 2 years, decision X-K).
   */
  entity: AuditEntity;
  entityId: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  oldValues?: Prisma.InputJsonValue;
  newValues?: Prisma.InputJsonValue;
}

/**
 * Told of each entry just written, inside its transaction (build program item 3b: the books hear
 * of the fees' and the donations' money this way, docs/accounts.md → Posting). It must return at
 * once and never touch the database: anything with an effect goes through
 * `RequestContext.afterCommit`. A throw is logged and never fails the write.
 */
export type AuditObserver = (entry: AuditEntry, tenantId: string) => void;

/**
 * Writes audit_logs (CLAUDE.md rule 6: every create/update/delete on marks, fees, payments and
 * attendance). It writes through the request transaction, so an audit row commits or rolls back
 * together with the change it describes. The actor is the authenticated caller; a background job
 * run without a person (TenantJobRunner with no actor) writes no actor.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  private readonly observers: AuditObserver[] = [];

  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
  ) {}

  async record(entry: AuditEntry): Promise<void> {
    const principal = this.context.principal;
    let tenantId: string;
    try {
      tenantId = this.context.requireTenantId();
    } catch {
      throw new InternalServerErrorException('Audit entries need a selected tenant');
    }
    await this.db.tx.auditLog.create({
      data: {
        tenantId,
        actorUserId: principal?.userId ?? null,
        entity: entry.entity,
        entityId: entry.entityId,
        action: entry.action,
        oldValues: entry.oldValues,
        newValues: entry.newValues,
      },
      select: { id: true },
    });
    for (const observe of this.observers) {
      try {
        observe(entry, tenantId);
      } catch (error) {
        this.logger.error(`Audit observer failed: ${(error as Error).message}`);
      }
    }
  }

  /** Many entries in one insert (the same actor and tenant), e.g. one per student of a run. */
  async recordMany(entries: AuditEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const principal = this.context.principal;
    let tenantId: string;
    try {
      tenantId = this.context.requireTenantId();
    } catch {
      throw new InternalServerErrorException('Audit entries need a selected tenant');
    }
    await this.db.tx.auditLog.createMany({
      data: entries.map((entry) => ({
        tenantId,
        actorUserId: principal?.userId ?? null,
        entity: entry.entity,
        entityId: entry.entityId,
        action: entry.action,
        oldValues: entry.oldValues,
        newValues: entry.newValues,
      })),
    });
    for (const entry of entries)
      for (const observe of this.observers) {
        try {
          observe(entry, tenantId);
        } catch (error) {
          this.logger.error(`Audit observer failed: ${(error as Error).message}`);
        }
      }
  }

  /** Register an observer (once, at module init). */
  observe(fn: AuditObserver): void {
    this.observers.push(fn);
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
