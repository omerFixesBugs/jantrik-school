import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import type { TenantTx } from '@jantrik/db';
import { ClsService, type ClsStore } from 'nestjs-cls';

/** Authenticated caller, from a verified access token. */
export interface Principal {
  userId: string;
  sessionId: string;
  /** Selected tenant, if any. */
  tenantId?: string;
}

/** A signed-in platform admin, from the session cookie (never an institute user). */
export interface PlatformPrincipal {
  adminId: string;
  sessionId: string;
  /** SHA-256 of the session token: the platform functions' context. */
  tokenHash: string;
  name: string;
}

/**
 * A kiosk's own login (phase 2 item 9c, docs/devices.md → Kiosk login): a tablet at the gate, no
 * person. Set by the kiosk login's transaction once the cookie's token is found active; reaches
 * only the kiosk's own routes under /kiosk.
 */
export interface KioskPrincipal {
  tenantId: string;
  credentialId: string;
  /** The kiosk (an active KIOSK device) the login belongs to. */
  deviceId: string;
  name: string;
}

export interface JantrikClsStore extends ClsStore {
  principal?: Principal;
  platform?: PlatformPrincipal;
  kiosk?: KioskPrincipal;
  /** The request's RLS-scoped transaction (set by TenantContextInterceptor). */
  tx?: TenantTx;
  /** Side effects to run once the request transaction has committed. */
  afterCommit?: (() => unknown | Promise<unknown>)[];
  /** The tenant of a background job (TenantJobRunner), which may run without a person. */
  jobTenantId?: string;
  /**
   * What the request does, for a read-only (ARCHIVED) institute: set by TenantContextInterceptor
   * before the request transaction opens (docs/exit.md → Read-only). Unset counts as a write.
   */
  access?: RequestAccess;
}

/** A request's method class and whether its route may write in a read-only institute. */
export interface RequestAccess {
  write: boolean;
  /**
   * `@AllowedWhenReadOnly()`: the export, the person's own password, and opening or replying to a
   * support ticket (POST /support/tickets, POST /support/tickets/:id/messages; docs/exit.md).
   */
  allowedWhenReadOnly: boolean;
  /**
   * `@AllowedWhenBillingLocked(kinds)`: the system's exits under which the route may still write
   * (self-serve step 5c, SS-5c.8): choosing the plan (PUT /billing/subscription) under a lapsed
   * trial, and claiming a bKash payment (POST /billing/claims) under a lapsed trial or an unpaid
   * invoice. Empty for every other route.
   */
  allowedWhenBillingLocked: readonly string[];
}

/**
 * Per-request state in AsyncLocalStorage (nestjs-cls): the caller, the RLS transaction, and
 * side effects deferred until commit.
 */
@Injectable()
export class RequestContext {
  private readonly logger = new Logger(RequestContext.name);

  constructor(private readonly cls: ClsService<JantrikClsStore>) {}

  get principal(): Principal | undefined {
    return this.cls.isActive() ? this.cls.get('principal') : undefined;
  }

  setPrincipal(principal: Principal): void {
    this.cls.set('principal', principal);
  }

  get platform(): PlatformPrincipal | undefined {
    return this.cls.isActive() ? this.cls.get('platform') : undefined;
  }

  setPlatform(platform: PlatformPrincipal): void {
    this.cls.set('platform', platform);
  }

  get kiosk(): KioskPrincipal | undefined {
    return this.cls.isActive() ? this.cls.get('kiosk') : undefined;
  }

  setKiosk(kiosk: KioskPrincipal): void {
    this.cls.set('kiosk', kiosk);
  }

  requireKiosk(): KioskPrincipal {
    const kiosk = this.kiosk;
    if (!kiosk) throw new InternalServerErrorException('No kiosk login');
    return kiosk;
  }

  /** What the request does (TenantContextInterceptor); unset counts as a write. */
  get access(): RequestAccess {
    const access = this.cls.isActive() ? this.cls.get('access') : undefined;
    return access ?? { write: true, allowedWhenReadOnly: false, allowedWhenBillingLocked: [] };
  }

  setAccess(access: RequestAccess): void {
    this.cls.set('access', access);
  }

  requirePlatform(): PlatformPrincipal {
    const platform = this.platform;
    if (!platform) throw new InternalServerErrorException('No platform session');
    return platform;
  }

  requirePrincipal(): Principal {
    const principal = this.principal;
    if (!principal) throw new InternalServerErrorException('No authenticated principal');
    return principal;
  }

  /**
   * The tenant this work belongs to: the caller's selected tenant, the tenant of a background job
   * (which may run with no person, e.g. the nightly fee dues run), or a kiosk login's (9c).
   */
  requireTenantId(): string {
    const tenantId =
      this.principal?.tenantId ??
      (this.cls.isActive() ? this.cls.get('jobTenantId') : undefined) ??
      this.kiosk?.tenantId;
    if (!tenantId) throw new InternalServerErrorException('No tenant selected');
    return tenantId;
  }

  get tx(): TenantTx | undefined {
    return this.cls.isActive() ? this.cls.get('tx') : undefined;
  }

  /**
   * Run `fn` after the request transaction commits; dropped if it rolls back. Use for anything
   * with an outside effect (queue jobs, SMS, cache invalidation). Outside a request transaction
   * (e.g. public auth routes) it runs immediately.
   */
  async afterCommit(fn: () => unknown | Promise<unknown>): Promise<void> {
    const queue = this.cls.isActive() ? this.cls.get('afterCommit') : undefined;
    if (queue) {
      queue.push(fn);
      return;
    }
    await fn();
  }

  /** Used by TenantContextInterceptor. */
  beginTransaction(tx: TenantTx): void {
    this.cls.set('tx', tx);
    this.cls.set('afterCommit', []);
  }

  /** Used by TenantContextInterceptor: returns queued callbacks and clears request tx state. */
  endTransaction(): (() => unknown | Promise<unknown>)[] {
    const queue = this.cls.get('afterCommit') ?? [];
    this.cls.set('tx', undefined);
    this.cls.set('afterCommit', undefined);
    return queue;
  }

  /** Run committed side effects; a failure is logged, never turned into a failed response. */
  async runAfterCommit(callbacks: (() => unknown | Promise<unknown>)[]): Promise<void> {
    for (const fn of callbacks) {
      try {
        await fn();
      } catch (error) {
        this.logger.error(`afterCommit callback failed: ${(error as Error).message}`);
      }
    }
  }
}
