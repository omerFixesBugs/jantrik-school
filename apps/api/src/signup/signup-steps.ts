import { HttpException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ModuleKey } from '@jantrik/db';
import { SIGNUP_SIGN_IN_PATH, signupApprovedSmsText, todayIn, type IsoDate } from '@jantrik/shared';
import { findUserForLogin } from '../auth/login-lookup.js';
import { Clock } from '../common/clock.js';
import type { Env } from '../config/env.js';
import { PlatformSystemService, type SignupRequestView } from '../platform/platform-system.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SmsService } from '../sms/sms.service.js';
import { InstituteProvisioning } from '../tenancy/institute-provisioning.service.js';

/** A name with Bangla letters is the person's Bangla name too (users.name_bn). */
const BANGLA = /[\u0980-\u09FF]/;

/**
 * The failures that abandon a request (platform_system_signup_failed, before its institute is
 * made): the link name taken by another institute, or the type gone, meanwhile.
 */
export const ABANDONING_FAILURES: ReadonlySet<string> = new Set([
  'SLUG_TAKEN',
  'UNKNOWN_INSTITUTE_TYPE',
]);

/** The error's code as the request records it (platform_system_signup_failed): never a message. */
export function failureCode(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const code =
      typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : undefined;
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code)) return code;
    return `HTTP_${error.getStatus()}`;
  }
  return 'INTERNAL';
}

/** What the steps did: the institute, whether the sign-up made its owner, and whether this try
 * registered it (false: done before, or meanwhile by another try). */
export interface SignupFinished {
  tenantId: string;
  userCreated: boolean;
  registered: boolean;
}

/**
 * The sign-up's steps after its request is written (self-serve step 6a, SS-6a.7), from the
 * request's stored values only (the submit's and the nightly job's alike), each recorded when
 * done, so a retry starts where the last try stopped:
 *  2. the person, found or made by the existing definer (InstituteProvisioning.findOrCreateOwner),
 *     and whether this sign-up made them (review round 1, A3: no account with the phone before
 *     it; a retry after a person was made but not recorded finds them, and counts them as found:
 *     the safe side, a login code then);
 *  3. the institute, InstituteProvisioning.create with the request's id for it, its owner ACTIVE
 *     and its picked modules on (CORE added), its profile's two names and its setup wizard;
 *  4. its self-serve trial: platform_system_register_institute, with the request's id alone.
 * A failure is counted on the request with its code and thrown again; a link name lost to
 * another institute before this one was made abandons the request (the database decides).
 * A request a platform admin approved (step 6c, SS-6c.5): the run that registers it (the
 * approval's, the nightly job's or the person's own retry; only one registers) sends the SMS that
 * says the institute is ready; a failure to queue it is logged, never the sign-up's failure.
 */
@Injectable()
export class SignupSteps {
  private readonly logger = new Logger(SignupSteps.name);

  constructor(
    private readonly system: PlatformSystemService,
    private readonly provisioning: InstituteProvisioning,
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly sms: SmsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async finish(r: SignupRequestView): Promise<SignupFinished> {
    try {
      let state = r.state;
      let userCreated = r.userCreated === true;
      let registered = false;
      const owner = {
        phone: r.phone,
        name: r.ownerName,
        nameBn: BANGLA.test(r.ownerName) ? r.ownerName : null,
      };
      if (state === 'RECEIVED') {
        const had = await findUserForLogin(this.prisma.client, { phone: r.phone });
        const userId = await this.provisioning.findOrCreateOwner(r.instituteId, owner);
        userCreated = await this.system.signupUserReady(r.id, userId, had === undefined);
        state = 'USER_READY';
      }
      if (state === 'USER_READY') {
        const year = Number(todayIn('Asia/Dhaka', this.clock.now()).slice(0, 4));
        await this.provisioning.create(
          {
            id: r.instituteId,
            name: r.instituteNameBn,
            profile: { nameBn: r.instituteNameBn, nameEn: r.instituteNameEn },
            slug: r.slug,
            instituteTypeKey: r.instituteTypeKey,
            modules: r.modules.filter((m) => m !== 'CORE') as ModuleKey[],
            academicYear: {
              name: String(year),
              startDate: `${year}-01-01` as IsoDate,
              endDate: `${year}-12-31` as IsoDate,
            },
            owner,
          },
          { signupRequestId: r.id },
          { ownerActive: true },
        );
        await this.system.signupInstituteReady(r.id);
        state = 'INSTITUTE_READY';
      }
      if (state === 'INSTITUTE_READY') {
        ({ registered } = await this.system.registerInstitute(r.id));
        if (registered && r.decidedAt) await this.sendApproved(r);
      }
      return { tenantId: r.instituteId, userCreated, registered };
    } catch (error) {
      // Counted on the request; a failure to count it hides nothing (the error goes on).
      await this.system.signupFailed(r.id, failureCode(error)).catch(() => undefined);
      throw error;
    }
  }

  /** SS-6c.5: one SMS, in the request's language, to sign in with a login code. */
  private async sendApproved(r: SignupRequestView): Promise<void> {
    try {
      const web = this.config.get('WEB_PUBLIC_URL', { infer: true });
      const link = web ? `${web.replace(/\/$/, '')}${SIGNUP_SIGN_IN_PATH}` : null;
      await this.sms.send(
        r.phone,
        signupApprovedSmsText({ locale: r.locale, link }),
        'SIGNUP_DECISION',
        {
          maskLog: true,
        },
      );
    } catch (error) {
      // The error's name only (as the nightly job logs): a message can carry the phone.
      this.logger.error(`sign-up ${r.id}: the approval's SMS failed: ${(error as Error).name}`);
    }
  }
}
