import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { ModuleKey, Role } from '@jantrik/db';
import type { ExitKind } from '@jantrik/shared';
import type { Request } from 'express';
import type { Principal } from './request-context.js';

export const IS_PUBLIC = 'jantrik:isPublic';
export const ROLES = 'jantrik:roles';
export const REQUIRED_MODULE = 'jantrik:requiredModule';
export const NO_RATE_LIMIT = 'jantrik:noRateLimit';

/** Route needs no access token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Caller needs at least one of these roles in the selected tenant (checked on every request). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

/**
 * Route belongs to a product module that must be enabled for the tenant. With several keys, every
 * one must be enabled: a module that does nothing without another (ONLINE_PAYMENTS needs FEES,
 * the admission CRM needs ADMISSION; self-serve 2a, SS-2a.5, SS-2a.6). A handler's own keys
 * replace its controller's.
 */
export const RequireModule = (...moduleKeys: [ModuleKey, ...ModuleKey[]]) =>
  SetMetadata(REQUIRED_MODULE, moduleKeys);

export const DEMO_LOCKED_ROUTE = 'jantrik:demoLocked';
/**
 * On the demo server (JANTRIK_DEMO) the route answers 403 DEMO_LOCKED: a change that would spoil
 * the shared demo institutes for the next visitor (a password, a role, the payment gateway).
 * Elsewhere it changes nothing. Checked by DemoLockGuard (docs/deploy-demo.md).
 */
export const DemoLocked = () => SetMetadata(DEMO_LOCKED_ROUTE, true);

/** Skip the global per-user / per-IP request limit (e.g. health checks). */
export const NoRateLimit = () => SetMetadata(NO_RATE_LIMIT, true);

/** The authenticated caller. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal | undefined =>
    ctx.switchToHttp().getRequest<Request & { principal?: Principal }>().principal,
);

export const USER_SCOPED = 'jantrik:userScoped';

export const OWN_TRANSACTION = 'jantrik:ownTransaction';
/**
 * The route opens its request transaction itself (`RequestTransaction.run`), after its slow part:
 * an upload's body is read and its image decoded before any database connection is taken, so a
 * slow phone line never holds one (docs/auth.md → Request pipeline). Guards (token, module,
 * roles, rate limits) still run first; everything that touches the database goes inside `run`.
 */
export const OwnTransaction = () => SetMetadata(OWN_TRANSACTION, true);

export const ALLOWED_WHEN_READ_ONLY = 'jantrik:allowedWhenReadOnly';
/**
 * A write the owners of a read-only (ARCHIVED) institute may still make: starting the full export
 * and its download link, and setting their own password (the export asks for it). Every other
 * POST, PUT, PATCH and DELETE of such an institute answers 403 INSTITUTE_READ_ONLY (the request
 * transaction's check, docs/exit.md → Read-only).
 */
export const AllowedWhenReadOnly = () => SetMetadata(ALLOWED_WHEN_READ_ONLY, true);

export const ALLOWED_WHEN_BILLING_LOCKED = 'jantrik:allowedWhenBillingLocked';
/** The system's exits a billing write may be allowed under (never an admin's). */
export type BillingLockKind = Exclude<ExitKind, 'ADMIN'>;
/**
 * A write the owners of an institute made read-only by the system's billing exit may still make,
 * while its open exit is one of `kinds` (self-serve step 5c, SS-5c.8; it was
 * `@AllowedWhenTrialLapsed()`): choosing the plan (PUT /billing/subscription, step 5a, SS-5a.11)
 * under TRIAL_LAPSED only, and claiming a bKash payment (POST /billing/claims, step 5b, SS-5b.3)
 * under TRIAL_LAPSED or UNPAID. Fail closed: read-only for any other exit (an admin's), or none
 * found, refuses it as every other write. The database re-checks the rest itself.
 */
export const AllowedWhenBillingLocked = (kinds: readonly BillingLockKind[]) =>
  SetMetadata(ALLOWED_WHEN_BILLING_LOCKED, [...kinds]);

/** Whether a route allowed under `allowed` may write while the open exit is `kind`. */
export function billingLockAllows(
  allowed: readonly string[],
  kind: string | null | undefined,
): boolean {
  return typeof kind === 'string' && kind !== 'ADMIN' && allowed.includes(kind);
}

export const PLATFORM = 'jantrik:platform';

/**
 * A platform route (Jantrik's own admins, /platform/*): the institute token guards skip it and
 * PlatformAuthGuard takes over. `login`: no session needed yet (the two login steps).
 */
export const PlatformRoute = (mode: 'session' | 'login' = 'session') => SetMetadata(PLATFORM, mode);

export const PLATFORM_TX_TIMEOUT = 'jantrik:platform-tx-timeout';
/**
 * A platform route whose request transaction may stay open longer than the default 15 s, e.g.
 * creating an institute (provisioning runs in its own transaction, up to 30 s, while the platform
 * transaction waits to record the plan and the audit entry).
 */
export const PlatformTxTimeout = (ms: number) => SetMetadata(PLATFORM_TX_TIMEOUT, ms);

/**
 * Run the request transaction with the user context only, ignoring the token's tenant.
 * For account-level routes (/auth/*) that must keep working even if the tenant is suspended.
 */
export const UserScoped = () => SetMetadata(USER_SCOPED, true);
