import { HttpException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  withContext,
  withTenant,
  type AuditEntity,
  type ModuleKey,
  type Role,
  type TenantTx,
} from '@jantrik/db';
import { INSTITUTE_READ_ONLY } from '@jantrik/shared';
import type { Redis } from 'ioredis';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS } from '../redis/redis.constants.js';

const CACHE_TTL_SEC = 300;
/**
 * The generation of the cached roles and modules, part of every entry's key. A release bumps it
 * when an API of the previous release, still running during the upgrade, could cache wrong
 * values that the new one would read. P1-J8 (generation 2): between `migrate` and the restart,
 * the old API sets settings the database no longer believes, reads no institute data, and would
 * cache empty roles and modules for CACHE_TTL_SEC (403s, skipped device and import jobs).
 * Generation 3 (module keys, 22 Dec 2026): `20261222064700_module_keys_on_for_existing` turns the
 * admission CRM, library, transport and assets on for existing institutes, but a modules list
 * cached before it (without the four) would lock those pages for up to CACHE_TTL_SEC after the
 * new API starts. (The previous release cannot read those rows at all, so its API and worker stop
 * before `migrate`: docs/deploy.md → Upgrades.)
 * Generation 4 (self-serve step 2a, 28 Dec 2026): the same for ADMISSION, NOTICES, DOCUMENTS and
 * ONLINE_PAYMENTS, which `20261228053641_module_keys_self_serve_on_for_existing` turns on; a list
 * cached before it would lock admission, notices, documents and online payments.
 */
export const ACCESS_CACHE_GENERATION = 4;
/** The institute's modules-cache version, bumped after the platform switches a module. */
export const modulesVersionKey = (tenantId: string) => `tenant:${tenantId}:modules:ver`;
export const modulesKey = (tenantId: string, version: string) =>
  `tenant:${tenantId}:modules:g${ACCESS_CACHE_GENERATION}:v${version}`;
/**
 * The member's roles-cache version, bumped after every committed role/status change. It has no
 * expiry (one small counter per member): a counter that expired could start again at a number
 * whose stale entry is still cached.
 */
export const rolesVersionKey = (tenantId: string, userId: string) =>
  `tenant:${tenantId}:user:${userId}:roles:ver`;
export const rolesKey = (tenantId: string, userId: string, version: string) =>
  `tenant:${tenantId}:user:${userId}:roles:g${ACCESS_CACHE_GENERATION}:v${version}`;

/**
 * Enabled modules per tenant and roles per member, cached in Redis for the guards.
 * Modules and roles are cached under a version (per institute, per member) that every change
 * bumps after commit (modules change only through the platform): a request that loaded the old
 * values just before the change can only write them under the old version, which nobody reads
 * any more (no stale re-cache). The TTL is only a safety net.
 */
@Injectable()
export class TenantAccessService {
  private readonly logger = new Logger(TenantAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly context: RequestContext,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async getEnabledModules(tenantId: string): Promise<ModuleKey[]> {
    // Version first, as for roles: a load that raced a change caches under the old version.
    const version = (await this.redis.get(modulesVersionKey(tenantId))) ?? '0';
    return this.cached(modulesKey(tenantId, version), () =>
      withTenant(this.prisma.client, tenantId, async (tx) =>
        (await tx.tenantModule.findMany({ where: { enabled: true } })).map((m) => m.moduleKey),
      ),
    );
  }

  async getRoles(tenantId: string, userId: string): Promise<Role[]> {
    // The version is read before loading: see the class comment.
    const version = (await this.redis.get(rolesVersionKey(tenantId, userId))) ?? '0';
    return this.cached(rolesKey(tenantId, userId, version), () =>
      withContext(this.prisma.client, { tenantId, userId }, async (tx) =>
        (await tx.membership.findMany({ where: { userId, status: 'ACTIVE' } })).map((m) => m.role),
      ),
    );
  }

  /**
   * Drop the institute's cached modules once the current request commits (a module was switched
   * on or off; tenant_modules is written only by the platform functions and by trial_set_module,
   * the owner's switch in a self-serve trial).
   */
  async invalidateModulesAfterCommit(tenantId: string): Promise<void> {
    await this.context.afterCommit(() => this.redis.incr(modulesVersionKey(tenantId)));
  }

  /**
   * Replace a member's roles in a tenant (e.g. ADMIN → TEACHER). Staff roles need a staff profile
   * (the institute's name for them, decision #5): add new staff through POST /staff instead.
   */
  async setMemberRoles(tenantId: string, userId: string, roles: Role[]): Promise<void> {
    await this.inTenant(tenantId, async (tx) => {
      if (roles.some((r) => r !== 'GUARDIAN' && r !== 'STUDENT')) {
        const profile = await tx.staffProfile.findFirst({
          where: { userId },
          select: { id: true },
        });
        if (!profile) throw new Error('Staff roles need a staff profile; use POST /staff');
      }
      await tx.membership.deleteMany({ where: { userId, role: { notIn: roles } } });
      for (const role of roles) {
        await tx.membership.upsert({
          where: { tenantId_userId_role: { tenantId, userId, role } },
          create: { tenantId, userId, role },
          update: {},
        });
      }
    });
    await this.invalidateRolesAfterCommit(tenantId, userId);
  }

  /**
   * The caller answers their own staff invitation to `tenantId`. Runs in its own transaction with
   * that tenant + the caller's user context, but only after finding INVITED rows for the caller
   * there; it changes only those rows (never anyone else's, never other statuses). The rows are
   * locked first (staff changes lock them too), and an accept must name exactly the roles the
   * invitee was shown. Audited.
   */
  async respondToInvitation(
    userId: string,
    tenantId: string,
    accept: boolean,
    expiresAfterMs: number,
    shownRoles: readonly string[] = [],
  ): Promise<void> {
    // The institute comes from the URL: sign a context for it only once the person has an
    // invitation there (P1-J8 review), read through their own person-only context.
    const [invited] = await withContext(
      this.prisma.client,
      { userId },
      (tx) =>
        tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.auth_list_my_memberships()
        WHERE tenant_id = ${tenantId}::uuid AND membership_status = 'INVITED'`,
    );
    if (!invited?.n) throw new NotFoundException('No invitation');
    await withContext(this.prisma.client, { tenantId, userId }, async (tx) => {
      // A read-only institute (its exit's access has ended) or a deleted one takes no new member,
      // owner or staff, and keeps its invitations as they are (review round 1 of #69, MF1). These
      // routes are user-scoped, so the request check (assertTenantAccess) does not run for them.
      const [tenant] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM public.tenants`;
      if (tenant && (tenant.status === 'ARCHIVED' || tenant.status === 'DELETED')) {
        throw apiError(
          409,
          INSTITUTE_READ_ONLY,
          'The institute is read-only: its invitations can no longer be answered',
        );
      }
      await tx.$queryRaw`
        SELECT id FROM public.memberships
        WHERE user_id = ${userId}::uuid AND status = 'INVITED'
        ORDER BY id
        FOR UPDATE`;
      // A fresh read after the lock: it also sees rows a concurrent role change committed.
      const rows = await tx.membership.findMany({
        where: { userId, status: 'INVITED' },
        select: { id: true, role: true, invitedAt: true },
      });
      if (rows.length === 0) throw new NotFoundException('No invitation');
      const sent = Math.max(...rows.map((r) => r.invitedAt?.getTime() ?? 0));
      if (sent + expiresAfterMs < Date.now()) {
        throw new HttpException(
          { statusCode: 410, code: 'INVITATION_EXPIRED', message: 'Expired' },
          410,
        );
      }
      const roles = rows.map((r) => r.role as string);
      if (
        accept &&
        (roles.length !== shownRoles.length || roles.some((r) => !shownRoles.includes(r)))
      ) {
        throw new HttpException(
          { statusCode: 409, code: 'INVITATION_CHANGED', message: 'The invitation changed' },
          409,
        );
      }
      const status = accept ? 'ACTIVE' : 'DECLINED';
      const { count } = await tx.membership.updateMany({
        where: { id: { in: rows.map((r) => r.id) }, userId, status: 'INVITED' },
        data: { status },
      });
      if (count !== rows.length) throw new NotFoundException('No invitation');
      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: userId,
          entity: 'membership' satisfies AuditEntity,
          entityId: userId,
          action: 'UPDATE',
          oldValues: { status: 'INVITED', roles: rows.map((r) => r.role) },
          newValues: { status, roles: rows.map((r) => r.role), by: 'invitee' },
        },
        select: { id: true },
      });
    });
    // Its own transaction has committed: a failed bump must not turn the answer into an error.
    await this.bumpRoles(tenantId, userId).catch(() => undefined);
  }

  /** Retire a member's cached roles once the current request commits (after any membership write). */
  async invalidateRolesAfterCommit(tenantId: string, userId: string): Promise<void> {
    await this.context.afterCommit(() => this.bumpRoles(tenantId, userId));
  }

  /** Errors are logged and rethrown; the old roles then last at most the cache TTL. */
  private async bumpRoles(tenantId: string, userId: string): Promise<void> {
    try {
      await this.redis.incr(rolesVersionKey(tenantId, userId));
    } catch (error) {
      this.logger.error(
        `roles cache bump failed for tenant ${tenantId} user ${userId}: ${(error as Error).message}`,
      );
      throw error;
    }
  }

  /** Use the request transaction when it is for this tenant; otherwise open one. */
  private async inTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    const tx = this.context.tx;
    if (tx && this.context.principal?.tenantId === tenantId) return fn(tx);
    return withTenant(this.prisma.client, tenantId, fn);
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = await this.redis.get(key);
    if (hit !== null) return JSON.parse(hit) as T;
    const value = await load();
    await this.redis.set(key, JSON.stringify(value), 'EX', CACHE_TTL_SEC);
    return value;
  }
}
