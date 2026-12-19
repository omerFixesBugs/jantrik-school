import { Injectable } from '@nestjs/common';
import { todayAt, type AssetAccess, type IsoDate } from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

/** The signed-in person's part in the register (P2-6.2). */
export interface AssetCaller extends Pick<AssetAccess, 'manage'> {
  userId: string;
}

/**
 * Who may do what in the asset register (phase 2 item 6, P2-6.2): OWNER/ADMIN manage everything;
 * every other staff role (the routes' roles) finds and views assets and adds a note or a problem.
 */
@Injectable()
export class AssetsAccessService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly roles: TenantAccessService,
    private readonly clock: Clock,
  ) {}

  get tenantId(): string {
    return this.context.requireTenantId();
  }

  async caller(): Promise<AssetCaller> {
    const p = this.context.requirePrincipal();
    const roles = await this.roles.getRoles(p.tenantId!, p.userId);
    return { userId: p.userId, manage: roles.includes('OWNER') || roles.includes('ADMIN') };
  }

  /** OWNER/ADMIN (403 `ASSETS_ADMIN_ONLY`). */
  async requireManage(): Promise<AssetCaller> {
    const c = await this.caller();
    if (!c.manage) throw apiError(403, 'ASSETS_ADMIN_ONLY', 'Only the owner or an admin');
    return c;
  }

  /** The time now (the test clock in tests). */
  now(): Date {
    return this.clock.now();
  }

  /** The institute's calendar day now (`todayAt`, the test day in tests). */
  async today(): Promise<IsoDate> {
    const t = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    return todayAt(t.timezone, this.clock.now());
  }
}
