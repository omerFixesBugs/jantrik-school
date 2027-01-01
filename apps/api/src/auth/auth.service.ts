import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { withContext, type Role } from '@jantrik/db';
import {
  isStaffRole,
  normalizeBdPhone,
  type AuthClient,
  type AuthResponse,
  type MembershipSummary,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import type { Principal } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import { InstituteExitService } from '../exits/institute-exit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';
import {
  findUserForLogin,
  findUserForPasswordLogin,
  listMemberships,
  listMembershipsFor,
  listPendingExits,
  pendingExits,
  type LoginUser,
} from './login-lookup.js';
import { LoginPrismaService } from './login-prisma.service.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';
import { newRefreshToken, SessionService, type SessionMeta } from './session.service.js';
import { ACCESS_TOKEN_TTL_SEC, TokenService } from './token.service.js';

const invalidCredentials = () => new UnauthorizedException('Invalid credentials');

/** The institutes whose move to read-only failed just now: not selectable in this answer. */
const closeFailed = (memberships: MembershipSummary[], failed: Set<string>) =>
  failed.size === 0
    ? memberships
    : memberships.map((m) => (failed.has(m.tenant.id) ? { ...m, selectable: false } : m));

type ResponseUser = AuthResponse['user'];

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly login: LoginPrismaService,
    private readonly db: Db,
    private readonly otp: OtpService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly tokens: TokenService,
    private readonly access: TenantAccessService,
    private readonly limiter: RateLimiter,
    private readonly config: ConfigService<Env, true>,
    private readonly exits: InstituteExitService,
  ) {}

  /**
   * The person's institutes whose exit's access has ended become read-only before a sign-in, a
   * refresh or a switch of institute is answered (docs/exit.md → Read-only): the daily sweep may
   * be late, a sign-in never.
   * Staff and guardians of such an institute are then refused; its owners get it read-only. An
   * institute whose move failed is left out (closed: its access has ended), and the person's other
   * institutes answer as usual (review round 2).
   */
  private async settledMemberships(userId: string): Promise<MembershipSummary[]> {
    const failed = await this.exits.settle(await listPendingExits(this.prisma.client, userId));
    return closeFailed(await listMembershipsFor(this.prisma.client, userId), failed);
  }

  requestOtp(phone: string, ip: string): Promise<void> {
    return this.otp.request(phone, ip);
  }

  async loginWithOtp(phone: string, code: string, client: AuthClient, meta: SessionMeta) {
    const user = await this.otp.verify(phone, code, meta.ip ?? 'unknown');
    if (!user) throw invalidCredentials();
    return this.completeLogin(user, client, meta);
  }

  async loginWithPassword(
    identifier: string,
    password: string,
    client: AuthClient,
    meta: SessionMeta,
  ) {
    const phone = normalizeBdPhone(identifier);
    const email = phone ? null : identifier.toLowerCase();
    const accountKey = `login-id:${phone ?? email}`;
    // Counted before the check (race-safe: parallel guesses can't all slip past a read-only
    // check), then cleared on success: in effect only failed attempts count per account.
    // The per-IP counter keeps every attempt.
    await this.limiter.consume(
      {
        key: `login-ip:${meta.ip}`,
        limit: this.config.get('LOGIN_PER_IP_PER_15MIN', { infer: true }),
        windowSec: 900,
      },
      {
        key: accountKey,
        limit: this.config.get('LOGIN_PER_IDENTIFIER_PER_15MIN', { infer: true }),
        windowSec: 900,
      },
    );

    // On the password login's own database login (P1-J): no ordinary request can read a hash.
    const found = await findUserForPasswordLogin(this.login.client, { phone, email });
    // Always verify (against a dummy hash if needed) so timing doesn't reveal unknown accounts.
    const ok = await this.passwords.verify(found?.password_hash, password);
    if (!found || !ok) throw invalidCredentials();
    const user: LoginUser = { id: found.id, name: found.name, locale: found.locale };
    // Passwords are for staff (sprint 1 P1): an active staff membership in an open institute.
    // Anyone else gets the same answer as a wrong password, and it counts as a failed attempt.
    const memberships = await this.settledMemberships(user.id);
    if (!memberships.some((m) => m.selectable && m.roles.some(isStaffRole))) {
      throw invalidCredentials();
    }
    await this.limiter.reset(accountKey);
    return this.completeLogin(user, client, meta, memberships);
  }

  /**
   * The sign-up's sign-in (self-serve step 6a, SS-6a.9): the phone was proven by a sign-up code
   * (the sign-up token, used once) and its institute was just made with it as the ACTIVE owner.
   * The normal session after a code, with that institute selected; the person's other institutes
   * are listed as at any sign-in. 401 when the phone has no account (never after a sign-up).
   */
  async loginAfterSignup(
    phone: string,
    tenantId: string,
    client: AuthClient,
    meta: SessionMeta,
  ): Promise<AuthResponse> {
    const user = await findUserForLogin(this.prisma.client, { phone });
    if (!user) throw invalidCredentials();
    return this.completeLogin(user, client, meta, undefined, tenantId);
  }

  /**
   * The signed-in person's own password again, for a step that needs it re-entered (the full
   * export, docs/exit.md, decision X-C). Runs in the request transaction (their own users row,
   * for the phone they sign in with), then the password login's lookup on its own login, as a
   * login does. Wrong guesses count against the same per-account limit as the login (5 in 15
   * minutes, then 429), so this is no second door for guessing. Answers 'NOT_SET' when the person
   * has no password (they set one first), never 401 (the web client would sign them out).
   */
  async verifyOwnPassword(userId: string, password: string): Promise<'OK' | 'WRONG' | 'NOT_SET'> {
    const me = await this.db.tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { phone: true },
    });
    const accountKey = `login-id:${me.phone}`;
    await this.limiter.consume({
      key: accountKey,
      limit: this.config.get('LOGIN_PER_IDENTIFIER_PER_15MIN', { infer: true }),
      windowSec: 900,
    });
    const found = await findUserForPasswordLogin(this.login.client, { phone: me.phone });
    // Always one argon2 verification (a dummy without a hash), so timing tells nothing either.
    const ok = await this.passwords.verify(
      found?.id === userId ? found.password_hash : null,
      password,
    );
    if (found?.id !== userId || !found.password_hash) return 'NOT_SET';
    if (!ok) return 'WRONG';
    await this.limiter.reset(accountKey);
    return 'OK';
  }

  /**
   * Users with exactly one selectable tenant are switched into it automatically; `prefer` (the
   * sign-up's new institute) is selected when it is selectable.
   */
  private async completeLogin(
    login: LoginUser,
    client: AuthClient,
    meta: SessionMeta,
    memberships?: MembershipSummary[],
    prefer?: string,
  ) {
    // The login lookup (a SECURITY DEFINER function) returns only what checking credentials
    // needs. Profile fields are read afterwards as the user, under the normal users RLS.
    const { nameBn, colorScheme } = await withContext(
      this.prisma.client,
      { userId: login.id },
      (tx) =>
        tx.user.findUniqueOrThrow({
          where: { id: login.id },
          select: { nameBn: true, colorScheme: true },
        }),
    );
    const user: ResponseUser = {
      id: login.id,
      name: login.name,
      nameBn,
      locale: login.locale,
      colorScheme,
    };
    // A password login settled them before its staff check.
    const selectable = (memberships ?? (await this.settledMemberships(user.id))).filter(
      (m) => m.selectable,
    );
    const active =
      (prefer ? selectable.find((m) => m.tenant.id === prefer) : undefined) ??
      (selectable.length === 1 ? selectable[0] : undefined);
    const { sessionId, refreshToken } = await this.sessions.create({
      userId: user.id,
      client: client === 'web' ? 'WEB' : 'MOBILE',
      activeTenantId: active?.tenant.id ?? null,
      meta,
    });
    return this.buildResponse(user, sessionId, active, refreshToken);
  }

  /**
   * Exchange a refresh token for a new pair (docs/auth.md → Tokens and sessions). Refreshes of one
   * token are serialised by its lock; inside it, in this order:
   * 1. what the token is: a retry gets the stored answer again, reuse revokes the session;
   * 2. a fresh token's whole answer is built (user, memberships, the new tokens);
   * 3. the answer is stored for retries;
   * 4. only then is the rotation committed.
   * A failure at any step before 4 leaves the token unrotated, so the client's retry rotates it
   * normally instead of being taken for reuse. Before step 3 the lock is fenced: if storing and
   * committing could outlast it, the refresh stops there (503) rather than race a second one.
   */
  async refresh(rawToken: string, meta: SessionMeta): Promise<AuthResponse> {
    return this.sessions.withRefreshLock(rawToken, async (lock) => {
      const state = await this.sessions.inspect(rawToken);
      if (state.kind === 'retry') return state.response;

      const { token } = state;
      const userId = token.userId;
      const { user, activeTenantId } = await withContext(
        this.prisma.client,
        { userId },
        async (tx) => ({
          user: await tx.user.findUniqueOrThrow({ where: { id: userId } }),
          activeTenantId: (
            await tx.session.findUniqueOrThrow({
              where: { id: token.sessionId },
              select: { activeTenantId: true },
            })
          ).activeTenantId,
        }),
      );
      let active: MembershipSummary | undefined;
      if (activeTenantId) {
        // Its institute may have become read-only today: this session is then revoked (unless the
        // person owns it), and the rotation below answers 401. If its move failed, the session
        // continues without it (as for a suspended one).
        active = (await this.settledMemberships(userId)).find(
          (m) => m.selectable && m.tenant.id === activeTenantId,
        );
      }

      const refreshToken = newRefreshToken();
      const response = await this.buildResponse(
        {
          id: user.id,
          name: user.name,
          nameBn: user.nameBn,
          locale: user.locale,
          colorScheme: user.colorScheme,
        },
        token.sessionId,
        active,
        refreshToken,
      );
      lock.fence();
      // Taken before the store, so the stored answer (30 s from now) outlives the database's
      // 30-second window, which counts from this time.
      const rotatedAt = new Date();
      await this.sessions.storeGrace(rawToken, token.sessionId, response);
      const outcome = await this.sessions.commitRotation(token, refreshToken, meta, {
        rotatedAt,
        // Tenant suspended or membership removed since: continue without a tenant.
        staleTenantId: activeTenantId && !active ? activeTenantId : null,
      });
      if (outcome === 'rotated-meanwhile') {
        // Only a lost lock lets this happen: retryable, never a sign-out.
        throw apiError(503, 'REFRESH_BUSY', 'Another refresh of this session is in progress');
      }
      if (outcome === 'session-revoked') throw new UnauthorizedException('Invalid credentials');
      return response;
    });
  }

  logout(principal: Principal): Promise<void> {
    return this.sessions.revoke(principal.sessionId, principal.userId, 'LOGOUT');
  }

  // ── Authenticated routes: run inside the request transaction (user context only) ──

  async me(principal: Principal) {
    const user = await this.db.tx.user.findUniqueOrThrow({
      where: { id: principal.userId },
      select: {
        id: true,
        name: true,
        nameBn: true,
        phone: true,
        email: true,
        locale: true,
        colorScheme: true,
      },
    });
    if (!principal.tenantId) return { user };
    const membership = (await listMemberships(this.db.tx)).find(
      (m) => m.tenant.id === principal.tenantId && m.selectable,
    );
    if (!membership) return { user };
    const roles = await this.access.getRoles(principal.tenantId, principal.userId);
    const { status: _status, ...tenant } = membership.tenant;
    return { user, tenant, roles };
  }

  memberships(): Promise<MembershipSummary[]> {
    return listMemberships(this.db.tx);
  }

  async switchTenant(principal: Principal, tenantId: string) {
    // As a sign-in: the person's institutes whose access has ended become read-only first, so a
    // session with none selected cannot switch into one and get a fresh token (review round 2,
    // nit 1). Read in this request's transaction; the move commits on its own, then the list
    // below sees it (READ COMMITTED). One whose move failed stays closed (refused here).
    const failed = await this.exits.settle(await pendingExits(this.db.tx));
    const membership = closeFailed(await listMemberships(this.db.tx), failed).find(
      (m) => m.tenant.id === tenantId && m.selectable,
    );
    if (!membership) throw new ForbiddenException('No access to this tenant');

    await this.db.tx.session.update({
      where: { id: principal.sessionId },
      data: { activeTenantId: tenantId },
    });
    const roles = await this.access.getRoles(tenantId, principal.userId);
    const accessToken = await this.tokens.signAccess({
      userId: principal.userId,
      sessionId: principal.sessionId,
      tenantId,
      roles,
    });
    const { status: _status, ...tenant } = membership.tenant;
    return { accessToken, expiresIn: ACCESS_TOKEN_TTL_SEC, tenant, roles };
  }

  private async buildResponse(
    user: ResponseUser,
    sessionId: string,
    active: MembershipSummary | undefined,
    refreshToken: string,
  ): Promise<AuthResponse> {
    const roles: Role[] | undefined = active?.roles;
    const accessToken = await this.tokens.signAccess({
      userId: user.id,
      sessionId,
      ...(active ? { tenantId: active.tenant.id, roles } : {}),
    });
    const response: AuthResponse = {
      accessToken,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      user: {
        id: user.id,
        name: user.name,
        nameBn: user.nameBn,
        locale: user.locale,
        colorScheme: user.colorScheme,
      },
      refreshToken,
    };
    if (active) {
      const { status: _status, ...tenant } = active.tenant;
      response.tenant = tenant;
      response.roles = active.roles;
    }
    return response;
  }
}
