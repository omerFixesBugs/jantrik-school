import { Injectable } from '@nestjs/common';
import { todayAt, type IsoDate } from '@jantrik/shared';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

/**
 * Who the signed-in person is in transport (phase 2 item 5, P2-5.2), the institute's calendar day
 * and the advisory locks. The routes' roles decide who reads (every staff role) and who writes
 * (OWNER/ADMIN); `manages()` only decides whether guardians' phones and deactivated students are
 * shown.
 */
@Injectable()
export class TransportAccessService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly roles: TenantAccessService,
    private readonly clock: Clock,
  ) {}

  get tenantId(): string {
    return this.context.requireTenantId();
  }

  get userId(): string {
    return this.context.requirePrincipal().userId;
  }

  /** OWNER or ADMIN here. */
  async manages(): Promise<boolean> {
    const p = this.context.requirePrincipal();
    const roles = await this.roles.getRoles(p.tenantId!, p.userId);
    return roles.includes('OWNER') || roles.includes('ADMIN');
  }

  /** The time now (the test clock in tests). */
  now(): Date {
    return this.clock.now();
  }

  /** The institute's calendar day now (`todayIn`, the test day in tests). */
  async today(): Promise<IsoDate> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return todayAt(t.timezone, this.clock.now());
  }

  /**
   * A transaction-long advisory lock named for this institute: `student:<id>`, `vehicle:<id>`,
   * `vehicle-numbers` or `route-names`. Order when several are taken: students (by id), then
   * a route's and a stop's rows, then vehicles (by id); the name locks first of all.
   */
  async lock(name: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`transport-${name}:${this.tenantId}`}, 0))`;
  }
}
