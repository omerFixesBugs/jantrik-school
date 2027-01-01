import { Injectable } from '@nestjs/common';
import type {
  ModuleKey,
  PlatformSignupRequest,
  PlatformSignupRequestPage,
  SignupQueueReason,
  SignupRequestState,
  UiLocale,
} from '@jantrik/shared';
import { PlatformDb, platformDbError } from './platform-db.js';
import type { SignupRequestView } from './platform-system.js';

/** A row of platform_list_signup_requests. */
interface RequestRow {
  id: string;
  state: SignupRequestState;
  queued_reason: SignupQueueReason | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
  decided_at: Date | null;
  decided_by_name: string | null;
  reject_reason: string | null;
  trial_released_at: Date | null;
  trial_released_by_name: string | null;
  trial_release_reason: string | null;
  institute_id: string | null;
  institute_name: string | null;
  institute_slug: string | null;
  institute_name_bn: string | null;
  institute_name_en: string | null;
  type_key: string;
  type_name_bn: string | null;
  type_name_en: string | null;
  slug: string;
  modules: ModuleKey[];
  student_count: number | null;
  terms_version: string;
  phone_masked: string | null;
  locale: UiLocale;
  attempts: number;
  last_error: string | null;
  forgotten: boolean;
  slug_free: boolean | null;
  total: bigint;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

/**
 * The platform admin's sign-up functions (self-serve step 6c, docs/plans/self-serve-saas.md →
 * "Part 2 as built: the platform side (6c)"), in the platform request's transaction: the
 * requests page (SS-6c.3), an approval (SS-6c.4), a rejection (SS-6c.6) and another trial
 * (SS-6c.7). Each is a platform_* definer that takes the admin from the signed context, decides
 * under its own locks and audits. Only src/platform calls them (platform-isolation.spec.ts);
 * src/signup's SignupDecisionsService adds what the database cannot know (the phone's
 * institutes, the steps after an approval, the SMS).
 */
@Injectable()
export class PlatformSignups {
  constructor(private readonly db: PlatformDb) {}

  async list(q: {
    state: string;
    institute?: string | undefined;
    page: number;
    pageSize: number;
  }): Promise<PlatformSignupRequestPage> {
    const query = (offset: number, limit: number) => this.db.tx.$queryRaw<RequestRow[]>`
      SELECT * FROM platform_list_signup_requests(${q.state}, ${q.institute ?? null}::uuid,
                                                  ${offset}::int, ${limit}::int)`;
    const rows = await query((q.page - 1) * q.pageSize, q.pageSize);
    const total = rows[0]?.total ?? (q.page > 1 ? ((await query(0, 1))[0]?.total ?? 0n) : 0n);
    return {
      items: rows.map((r): PlatformSignupRequest => ({
        id: r.id,
        state: r.state,
        queuedReason: r.queued_reason,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
        completedAt: iso(r.completed_at),
        decidedAt: iso(r.decided_at),
        decidedBy: r.decided_by_name,
        rejectReason: r.reject_reason,
        trialReleasedAt: iso(r.trial_released_at),
        trialReleasedBy: r.trial_released_by_name,
        trialReleaseReason: r.trial_release_reason,
        institute:
          r.institute_name !== null && r.institute_id !== null && r.institute_slug !== null
            ? { id: r.institute_id, name: r.institute_name, slug: r.institute_slug }
            : null,
        instituteNameBn: r.institute_name_bn,
        instituteNameEn: r.institute_name_en,
        type: { key: r.type_key, nameBn: r.type_name_bn, nameEn: r.type_name_en },
        slug: r.slug,
        modules: r.modules,
        studentCount: r.student_count,
        termsVersion: r.terms_version,
        phoneMasked: r.phone_masked,
        locale: r.locale,
        attempts: r.attempts,
        lastError: r.last_error,
        forgotten: r.forgotten,
        slugFree: r.slug_free,
      })),
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  /** The waiting request moved on (RECEIVED, its institute's id), as the steps read it. */
  async approve(id: string, slug: string | undefined, ip: string): Promise<SignupRequestView> {
    const [row] = await this.db.tx.$queryRaw<{ v: SignupRequestView }[]>`
      SELECT platform_approve_signup(${id}::uuid, ${slug ?? null}::text, ${ip}) AS v`.catch(
      platformDbError,
    );
    return row!.v;
  }

  /** REJECTED with the reason; the cleared phone returned once, with the request's language. */
  async reject(
    id: string,
    reason: string,
    ip: string,
  ): Promise<{ phone: string | null; locale: UiLocale }> {
    const [row] = await this.db.tx.$queryRaw<{ v: { phone: string | null; locale: UiLocale } }[]>`
      SELECT platform_reject_signup(${id}::uuid, ${reason}, ${ip}) AS v`.catch(platformDbError);
    return row!.v;
  }

  /** A completed request no longer holds its phone. */
  async release(id: string, reason: string, ip: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT platform_release_signup_trial(${id}::uuid, ${reason}, ${ip})`.catch(platformDbError);
  }

  /**
   * The phone's released requests (SS-6c.7), for the approval's one-trial check: in this request's
   * transaction, so an approval under the open's lock takes no second connection from the
   * platform's pool (review round 1).
   */
  async released(phoneHash: string): Promise<string[]> {
    const [row] = await this.db.tx.$queryRaw<{ ids: string[] | null }[]>`
      SELECT platform_system_signup_released(${phoneHash})::text[] AS ids`.catch(platformDbError);
    return row?.ids ?? [];
  }
}
