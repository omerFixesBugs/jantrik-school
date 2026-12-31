import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { formatIdentifier, todayIn } from '@jantrik/shared';
import type { Job } from 'bullmq';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import type { Env } from '../config/env.js';
import { SMS_PROVIDER, type SmsProvider } from '../sms/sms.providers.js';
import { TenantSmsService } from '../sms/tenant-sms.service.js';
import { Db } from '../tenancy/db.service.js';
import { TenantJobRunner } from '../tenancy/tenant-job-runner.service.js';
import {
  ADMISSION_OTP_JOB,
  ADMISSION_SMS_QUEUE,
  ADMISSION_SUBMITTED_JOB,
  admissionCodeText,
  MASKED_CODE,
  type AdmissionOtpJob,
  type AdmissionSubmittedJob,
} from './public/admission-otp.service.js';

const isLastAttempt = (job: Job): boolean => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

/**
 * The public form's two SMS (sprint 1 P3b, decision P3-C), each in its institute's own context
 * opened from ids our code resolved (never from the browser):
 * - the code: logged in the institute's sms_logs with the code masked, outside its daily cap but
 *   counted in the day's total (P3-D), then sent. A self-serve institute's row comes with the job
 *   (written as the code was issued, under its plan's ceiling: 6a's review round 2, A); a
 *   platform-made one's is written here; a row no longer QUEUED (sent, or failed for good) is
 *   not sent again;
 * - "application received" (S11): through TenantSmsService.queue, skipped over the cap.
 */
@Processor(ADMISSION_SMS_QUEUE)
export class AdmissionSmsProcessor extends WorkerHost {
  private readonly logger = new Logger(AdmissionSmsProcessor.name);

  constructor(
    @Inject(SMS_PROVIDER) private readonly provider: SmsProvider,
    private readonly runner: TenantJobRunner,
    private readonly tenantSms: TenantSmsService,
    private readonly settings: AttendanceSettingsService,
    private readonly db: Db,
    private readonly config: ConfigService<Env, true>,
  ) {
    super();
  }

  async process(job: Job<AdmissionOtpJob | AdmissionSubmittedJob>): Promise<void> {
    if (job.name === ADMISSION_OTP_JOB) return this.code(job as Job<AdmissionOtpJob>);
    if (job.name === ADMISSION_SUBMITTED_JOB) {
      return this.submitted(job as Job<AdmissionSubmittedJob>);
    }
  }

  private async instituteName(locale: 'bn' | 'en'): Promise<string> {
    const tx = this.db.tx;
    const [tenant, profile] = await Promise.all([
      tx.tenant.findFirstOrThrow({ select: { name: true, timezone: true } }),
      tx.instituteProfile.findFirst({ select: { nameBn: true, nameEn: true } }),
    ]);
    return (locale === 'bn' ? profile?.nameBn : profile?.nameEn) ?? tenant.name;
  }

  private async code(job: Job<AdmissionOtpJob>): Promise<void> {
    const { tenantId, phone, code, locale } = job.data;
    // One row per job: given when the code was issued, or written by the first run; a retry after
    // a failed send reuses it (its id is kept on the job).
    let logId = job.data.smsLogId;
    const text = await this.runner.run(tenantId, async () => {
      if (logId) {
        // Sent only while its row is QUEUED, as prepare() does for the other SMS: a job run again
        // after its send (a stalled one) sends nothing (6a's review round 3, SS-6a.39).
        const row = await this.db.tx.smsLog.findUnique({
          where: { id: logId },
          select: { status: true },
        });
        if (row?.status !== 'QUEUED') return null;
      }
      const institute = await this.instituteName(locale);
      const real = admissionCodeText(locale, institute, code);
      if (!logId) {
        const tenant = await this.db.tx.tenant.findFirstOrThrow({ select: { timezone: true } });
        logId = await this.tenantSms.recordOutsideCap({
          purpose: 'ADMISSION_OTP',
          phone,
          body: admissionCodeText(locale, institute, MASKED_CODE),
          segmentsOf: real,
          localDate: todayIn(tenant.timezone),
        });
      }
      return real;
    });
    if (text === null) return;
    await job.updateData({ ...job.data, smsLogId: logId });
    try {
      await this.provider.send(phone, text);
    } catch (error) {
      this.logger.error(`admission code SMS failed: ${(error as Error).name}`);
      if (isLastAttempt(job)) {
        await this.runner.run(tenantId, () =>
          this.tenantSms.markFailed(logId!, (error as Error).message),
        );
      }
      throw error;
    }
    await this.runner.run(tenantId, () => this.tenantSms.markSent(logId!));
  }

  private async submitted(job: Job<AdmissionSubmittedJob>): Promise<void> {
    const { tenantId, applicationId, slug } = job.data;
    await this.runner.run(tenantId, async () => {
      const tx = this.db.tx;
      const app = await tx.admissionApplication.findUnique({
        where: { id: applicationId },
        select: { phone: true, applicationNo: true },
      });
      if (!app) return;
      const tenant = await tx.tenant.findFirstOrThrow({
        select: { timezone: true, defaultLocale: true },
      });
      const locale = tenant.defaultLocale === 'en' ? 'en' : 'bn';
      const institute = await this.instituteName(locale);
      const web = this.config.get('WEB_PUBLIC_URL', { infer: true });
      const link = web ? ` ${web.replace(/\/$/, '')}/apply/${slug}/status` : '';
      const no = formatIdentifier(app.applicationNo);
      const body =
        locale === 'bn'
          ? `${institute}: ভর্তির আবেদন জমা হয়েছে। আবেদন নম্বর ${no}।${link}`
          : `${institute}: admission application received. Application no ${no}.${link}`;
      await this.tenantSms.queue({
        purpose: 'ADMISSION_SUBMITTED',
        phone: app.phone,
        body,
        localDate: todayIn(tenant.timezone),
        dedupeKey: `admission-submitted:${applicationId}`,
        relatedEntity: 'admission_application',
        relatedId: applicationId,
        delayMs: 0,
        dailyCap: await this.settings.smsDailyCap(),
        overCap: 'SKIP',
      });
    });
  }
}
