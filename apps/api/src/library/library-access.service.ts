import { Injectable } from '@nestjs/common';
import { todayAt, type IsoDate, type LibraryAccess } from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

/** The signed-in person's part in the library (P2-4.2). */
export interface LibraryCaller extends LibraryAccess {
  userId: string;
}

/**
 * Who may do what in the library (phase 2 item 4, P2-4.2): OWNER/ADMIN manage everything; a
 * keeper they named (an ACTIVE staff member here: the routes' roles) issues, returns, renews,
 * adds copies and reads the overdue list; every other staff role reads the catalogue.
 */
@Injectable()
export class LibraryAccessService {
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

  async caller(): Promise<LibraryCaller> {
    const p = this.context.requirePrincipal();
    const roles = await this.roles.getRoles(p.tenantId!, p.userId);
    const manage = roles.includes('OWNER') || roles.includes('ADMIN');
    const keeper =
      (await this.db.tx.libraryKeeper.findFirst({
        where: { userId: p.userId, removedAt: null },
        select: { id: true },
      })) !== null;
    return { userId: p.userId, manage, keeper, circulate: manage || keeper };
  }

  /** OWNER/ADMIN or a keeper (403 `LIBRARY_KEEPERS_ONLY`). */
  async requireCirculate(): Promise<LibraryCaller> {
    const c = await this.caller();
    if (!c.circulate) {
      throw apiError(403, 'LIBRARY_KEEPERS_ONLY', 'Only the library’s keepers and the office');
    }
    return c;
  }

  /** OWNER/ADMIN (403 `LIBRARY_ADMIN_ONLY`). */
  async requireManage(): Promise<LibraryCaller> {
    const c = await this.caller();
    if (!c.manage) throw apiError(403, 'LIBRARY_ADMIN_ONLY', 'Only the owner or an admin');
    return c;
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

  async timezone(): Promise<string> {
    return (await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } })).timezone;
  }
}
