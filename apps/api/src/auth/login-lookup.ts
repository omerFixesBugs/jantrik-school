import { withContext, type PrismaClient, type Role } from '@jantrik/db';
import { INVITATION_DAYS, type IsoDate, type MembershipSummary } from '@jantrik/shared';

export interface LoginUser {
  id: string;
  name: string;
  locale: 'bn' | 'en';
}

/**
 * Login lookup through the SECURITY DEFINER function (users RLS hides everyone otherwise), on the
 * app login. It returns who the person is, never password data (P1-J).
 */
export async function findUserForLogin(
  prisma: PrismaClient,
  by: { phone?: string | null; email?: string | null },
): Promise<LoginUser | undefined> {
  const rows = await prisma.$queryRaw<LoginUser[]>`
    SELECT id::text, name, locale::text AS locale
    FROM auth_find_user_for_login(${by.phone ?? null}, ${by.email ?? null})`;
  return rows[0];
}

/**
 * The password login's lookup, with the stored hash (null: no password). `login` must be the
 * password login's own database login (LoginPrismaService, jantrik_login_app): it is the only
 * one that may run this function, so no ordinary request can reach a hash (P1-J).
 */
export async function findUserForPasswordLogin(
  login: PrismaClient,
  by: { phone?: string | null; email?: string | null },
): Promise<(LoginUser & { password_hash: string | null }) | undefined> {
  const rows = await login.$queryRaw<(LoginUser & { password_hash: string | null })[]>`
    SELECT id::text, name, locale::text AS locale, password_hash
    FROM auth_find_user_for_password_login(${by.phone ?? null}, ${by.email ?? null})`;
  return rows[0];
}

interface MembershipRow {
  tenant_id: string;
  tenant_slug: string;
  tenant_name: string;
  tenant_status: MembershipSummary['tenant']['status'];
  role: Role;
  membership_status: 'ACTIVE' | 'DISABLED' | 'INVITED' | 'DECLINED';
  invited_at: Date | null;
}

/** When an invitation sent at `invitedAt` expires. */
export const inviteExpiry = (invitedAt: Date): Date =>
  new Date(invitedAt.getTime() + INVITATION_DAYS * 24 * 3600 * 1000);

const SELECTABLE_TENANT = new Set(['ACTIVE', 'TRIAL']);
/**
 * A read-only institute (ARCHIVED: its exit's access has ended) stays selectable for its owners
 * only, to read and export (decision X-B, docs/exit.md → Read-only); staff and guardians are
 * refused.
 */
const selectableFor = (status: string, roles: readonly Role[]): boolean =>
  roles.length > 0 &&
  (SELECTABLE_TENANT.has(status) || (status === 'ARCHIVED' && roles.includes('OWNER')));

/** Memberships of the current user, grouped per tenant. Run in the person's signed context (withContext({ userId })). */
export async function listMemberships(
  query: Pick<PrismaClient, '$queryRaw'>,
): Promise<MembershipSummary[]> {
  const rows = await query.$queryRaw<MembershipRow[]>`
    SELECT tenant_id::text, tenant_slug, tenant_name, tenant_status::text AS tenant_status,
           role::text AS role, membership_status::text AS membership_status, invited_at
    FROM auth_list_my_memberships()`;
  const now = Date.now();

  const byTenant = new Map<string, MembershipSummary>();
  for (const row of rows) {
    let summary = byTenant.get(row.tenant_id);
    if (!summary) {
      summary = {
        tenant: {
          id: row.tenant_id,
          slug: row.tenant_slug,
          name: row.tenant_name,
          status: row.tenant_status,
        },
        roles: [],
        selectable: false,
        invitation: null,
      };
      byTenant.set(row.tenant_id, summary);
    }
    if (row.membership_status === 'ACTIVE') {
      summary.roles.push(row.role);
      summary.selectable = selectableFor(row.tenant_status, summary.roles);
    } else if (
      row.membership_status === 'INVITED' &&
      row.invited_at &&
      inviteExpiry(row.invited_at).getTime() > now &&
      SELECTABLE_TENANT.has(row.tenant_status)
    ) {
      // Pending staff invitation (not expired): no access until accepted.
      const expiresAt = inviteExpiry(row.invited_at).toISOString();
      summary.invitation ??= { roles: [], expiresAt };
      summary.invitation.roles.push(row.role);
    }
  }
  // Institutes known only through a declined/expired invitation or a disabled membership with
  // nothing else to show are left out.
  return [...byTenant.values()].filter(
    (m) => m.roles.length > 0 || m.invitation || hadOtherMembership(rows, m.tenant.id),
  );
}

/** Disabled memberships keep showing (as "unavailable"), as before invitations existed. */
function hadOtherMembership(rows: MembershipRow[], tenantId: string): boolean {
  return rows.some((r) => r.tenant_id === tenantId && r.membership_status === 'DISABLED');
}

/**
 * The person's institutes with an exit not yet read-only (auth_my_pending_exits): the sign-in and
 * the refresh make those whose access has ended read-only first (InstituteExitService.settle).
 */
export function listPendingExits(
  prisma: PrismaClient,
  userId: string,
): Promise<{ tenantId: string; accessEndsOn: IsoDate; timezone: string }[]> {
  return withContext(prisma, { userId }, (tx) => pendingExits(tx));
}

/** `listPendingExits` in the person's signed context already open (a request transaction). */
export async function pendingExits(
  query: Pick<PrismaClient, '$queryRaw'>,
): Promise<{ tenantId: string; accessEndsOn: IsoDate; timezone: string }[]> {
  const rows = await query.$queryRaw<
    { tenant_id: string; access_ends_on: Date; timezone: string }[]
  >`
    SELECT tenant_id::text AS tenant_id, access_ends_on, timezone
    FROM public.auth_my_pending_exits()`;
  return rows.map((r) => ({
    tenantId: r.tenant_id,
    accessEndsOn: r.access_ends_on.toISOString().slice(0, 10) as IsoDate,
    timezone: r.timezone,
  }));
}

/**
 * Whether the person with this phone owns an institute (self-serve step 6a, SS-6a.13: "sign in
 * instead"): an ACTIVE OWNER membership, or a pending OWNER invitation, in an institute that is
 * not a tombstone. No account: false. `except`: institutes passed over: the one of the phone's own
 * unfinished sign-up (review round 1 of 6a, A4), which a retry goes on with, and those of its
 * requests a platform admin released for another trial (self-serve step 6c, SS-6c.7).
 */
export async function ownsAnInstitute(
  prisma: PrismaClient,
  phone: string,
  except: readonly string[] = [],
): Promise<boolean> {
  const user = await findUserForLogin(prisma, { phone });
  if (!user) return false;
  const memberships = await listMembershipsFor(prisma, user.id);
  return memberships.some(
    (m) =>
      !except.includes(m.tenant.id) &&
      m.tenant.status !== 'DELETED' &&
      (m.roles.includes('OWNER') || (m.invitation?.roles.includes('OWNER') ?? false)),
  );
}

/** `listMemberships` for a user outside a request transaction (login, refresh). */
export function listMembershipsFor(
  prisma: PrismaClient,
  userId: string,
): Promise<MembershipSummary[]> {
  return withContext(prisma, { userId }, (tx) => listMemberships(tx));
}
