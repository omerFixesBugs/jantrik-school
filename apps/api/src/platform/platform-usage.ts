import {
  Body,
  Controller,
  Get,
  Injectable,
  InternalServerErrorException,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  platformBillingModelsSchema,
  platformBkashNumberSchema,
  platformModulePricesSchema,
  platformMonthlyMinimumSchema,
  platformSettingsSchema,
  platformSignupSettingsSchema,
  platformTrialSettingsSchema,
  platformUsageQuerySchema,
  todayIn,
  type PlatformModulePrice,
  type PlatformSettings,
  type PlatformSmsTotals,
  type PlatformUsage,
  type PlatformUsageInstitute,
} from '@jantrik/shared';
import type { Request } from 'express';
import type { z } from 'zod';
import { apiError } from '../common/api-error.js';
import { PlatformRoute } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { PlatformDb, platformDbError } from './platform-db.js';
import { SignupTermsGate } from './signup-terms-gate.js';

class UsageQueryDto extends zodDto(platformUsageQuerySchema) {}
class SettingsDto extends zodDto(platformSettingsSchema) {}
class ModulePricesDto extends zodDto(platformModulePricesSchema) {}
class MonthlyMinimumDto extends zodDto(platformMonthlyMinimumSchema) {}
class BillingModelsDto extends zodDto(platformBillingModelsSchema) {}
class TrialSettingsDto extends zodDto(platformTrialSettingsSchema) {}
class BkashNumberDto extends zodDto(platformBkashNumberSchema) {}
class SignupSettingsDto extends zodDto(platformSignupSettingsSchema) {}

interface RawSettings extends Omit<PlatformSettings, 'modulePrices' | 'signupTermsPublished'> {
  modulePrices: PlatformModulePrice[];
}

interface RawUsage {
  month: string;
  institutes: PlatformUsage['institutes'];
  activeStudents: number;
  institutesSms: PlatformSmsTotals;
  loginSms: PlatformSmsTotals;
  smsCostPerSegmentPaisa: number;
}

interface UsageRow {
  id: string;
  name: string;
  slug: string;
  status: PlatformUsageInstitute['status'];
  active_students: bigint;
  sms_sent: bigint;
  sms_segments: bigint;
  sms_cost_paisa: bigint;
  imports: bigint;
  last_activity_at: Date | null;
  total: bigint;
}

/**
 * What the platform costs to run (part 4): SMS sent by institutes and as login codes, at the
 * rate each was sent at, per month and per institute. Counts and costs only, never an SMS text or
 * a phone number. The rate itself is a platform setting (audited), as are the list price of every
 * module and the monthly minimum (self-serve step 2b, SS-2b.1, SS-2b.2).
 */
@Injectable()
export class PlatformUsageService {
  constructor(
    private readonly db: PlatformDb,
    private readonly terms: SignupTermsGate,
  ) {}

  async usage(q: z.output<typeof platformUsageQuerySchema>): Promise<PlatformUsage> {
    const month = q.month ?? todayIn('Asia/Dhaka').slice(0, 7);
    const day = `${month}-01`;
    const [summary] = await this.db.tx.$queryRaw<{ v: RawUsage }[]>`
      SELECT platform_usage(${day}::date) AS v`;
    const query = (offset: number, limit: number) => this.db.tx.$queryRaw<UsageRow[]>`
      SELECT * FROM platform_usage_institutes(${day}::date, ${offset}::int, ${limit}::int)`;
    const rows = await query((q.page - 1) * q.pageSize, q.pageSize);
    const total = rows[0]?.total ?? (q.page > 1 ? ((await query(0, 1))[0]?.total ?? 0n) : 0n);
    const s = summary!.v;
    return {
      month,
      institutes: s.institutes,
      activeStudents: s.activeStudents,
      institutesSms: s.institutesSms,
      loginSms: s.loginSms,
      totalCostPaisa: s.institutesSms.costPaisa + s.loginSms.costPaisa,
      smsCostPerSegmentPaisa: s.smsCostPerSegmentPaisa,
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        slug: r.slug,
        status: r.status,
        activeStudents: Number(r.active_students),
        smsSent: Number(r.sms_sent),
        smsSegments: Number(r.sms_segments),
        smsCostPaisa: Number(r.sms_cost_paisa),
        importsThisMonth: Number(r.imports),
        lastActivityAt: r.last_activity_at?.toISOString() ?? null,
      })),
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async settings(): Promise<PlatformSettings> {
    const [row] = await this.db.tx.$queryRaw<{ v: RawSettings | null }[]>`
      SELECT platform_get_settings() AS v`;
    const v = row?.v;
    if (!v) throw new InternalServerErrorException('The platform settings row is missing');
    return {
      ...v,
      signupTermsPublished: this.terms.published(),
      updatedAt: new Date(v.updatedAt).toISOString(),
      modulePrices: v.modulePrices.map((p) => ({
        ...p,
        updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : null,
      })),
    };
  }

  /** List prices (SS-2b.1): any modules at once; only a change is written and audited. */
  async setModulePrices(
    prices: z.output<typeof platformModulePricesSchema>['prices'],
    ip: string,
  ): Promise<PlatformSettings> {
    await this.db.tx.$executeRaw`
      SELECT platform_set_module_prices(${JSON.stringify(prices)}::jsonb, ${ip})`.catch(
      platformDbError,
    );
    return this.settings();
  }

  /** The list's monthly minimum (SS-2b.2), audited. */
  async setMonthlyMinimum(paisa: number, ip: string): Promise<PlatformSettings> {
    await this.db.tx.$executeRaw`SELECT platform_set_monthly_minimum(${paisa}::int, ${ip})`.catch(
      platformDbError,
    );
    return this.settings();
  }

  /** Which ways an owner may pay (SS-2c.7), audited; nothing reads it before step 4b. */
  async setBillingModels(
    models: z.output<typeof platformBillingModelsSchema>['billingModels'],
    ip: string,
  ): Promise<PlatformSettings> {
    await this.db.tx.$executeRaw`SELECT platform_set_billing_models(${models}, ${ip})`.catch(
      platformDbError,
    );
    return this.settings();
  }

  /**
   * A self-serve trial's length and SMS a day (SS-4a.2), set together and audited. Nothing reads
   * them before step 6's sign-up, so no institute changes.
   */
  async setTrialSettings(
    input: z.output<typeof platformTrialSettingsSchema>,
    ip: string,
  ): Promise<PlatformSettings> {
    await this.db.tx.$executeRaw`
      SELECT platform_set_trial_settings(${input.trialDays}::int, ${input.trialSmsDailyCap}::int,
        ${ip})`.catch(platformDbError);
    return this.settings();
  }

  /**
   * Jantrik's bKash number (self-serve step 5b, SS-5b.1), set or cleared (null) and audited.
   * While none is set the owners' page shows no claim form and a claim is refused; clearing it
   * leaves the claims already waiting to be decided.
   */
  async setBkashNumber(number: string | null, ip: string): Promise<PlatformSettings> {
    await this.db.tx.$executeRaw`SELECT platform_set_bkash_number(${number}::text, ${ip})`.catch(
      platformDbError,
    );
    return this.settings();
  }

  /**
   * Sign-up's mode and daily cap (self-serve step 6c, SS-6c.1), set together through 6a's
   * platform_set_signup_settings (audited SETTINGS_SIGNUP). While the approved Terms are not
   * published (SS-6c.2), only CLOSED: 409 TERMS_NOT_PUBLISHED before anything is written.
   */
  async setSignupSettings(
    input: z.output<typeof platformSignupSettingsSchema>,
    ip: string,
  ): Promise<PlatformSettings> {
    if (input.signupMode !== 'CLOSED' && !this.terms.published()) {
      throw apiError(409, 'TERMS_NOT_PUBLISHED', 'Publish the approved Terms first', {
        field: 'signupMode',
      });
    }
    await this.db.tx.$executeRaw`
      SELECT platform_set_signup_settings(${input.signupMode}, ${input.signupDailyCap}::int,
        ${ip})`.catch(platformDbError);
    return this.settings();
  }

  async setSmsCost(paisa: number, ip: string): Promise<PlatformSettings> {
    await this.db.tx.$executeRaw`SELECT platform_set_sms_cost(${paisa}::int, ${ip})`.catch(
      platformDbError,
    );
    return this.settings();
  }
}

@Controller('platform')
@PlatformRoute()
export class PlatformUsageController {
  constructor(private readonly usage: PlatformUsageService) {}

  @Get('usage')
  get(@Query() q: UsageQueryDto): Promise<PlatformUsage> {
    return this.usage.usage(q);
  }

  @Get('settings')
  settings(): Promise<PlatformSettings> {
    return this.usage.settings();
  }

  @Put('settings')
  setSettings(@Body() dto: SettingsDto, @Req() req: Request): Promise<PlatformSettings> {
    return this.usage.setSmsCost(dto.smsCostPerSegmentPaisa, req.ip ?? 'unknown');
  }

  /** The list price of any modules (self-serve step 2b, SS-2b.1). */
  @Put('settings/module-prices')
  setModulePrices(@Body() dto: ModulePricesDto, @Req() req: Request): Promise<PlatformSettings> {
    return this.usage.setModulePrices(dto.prices, req.ip ?? 'unknown');
  }

  /** The list's monthly minimum (SS-2b.2). */
  @Put('settings/monthly-minimum')
  setMonthlyMinimum(
    @Body() dto: MonthlyMinimumDto,
    @Req() req: Request,
  ): Promise<PlatformSettings> {
    return this.usage.setMonthlyMinimum(dto.monthlyMinimumPaisa, req.ip ?? 'unknown');
  }

  /** Modules, packages or both (self-serve step 2c, SS-2c.7). */
  @Put('settings/billing-models')
  setBillingModels(@Body() dto: BillingModelsDto, @Req() req: Request): Promise<PlatformSettings> {
    return this.usage.setBillingModels(dto.billingModels, req.ip ?? 'unknown');
  }

  /** A self-serve trial's length and SMS a day (self-serve step 4a, SS-4a.2). */
  @Put('settings/trial')
  setTrialSettings(@Body() dto: TrialSettingsDto, @Req() req: Request): Promise<PlatformSettings> {
    return this.usage.setTrialSettings(dto, req.ip ?? 'unknown');
  }

  /** Sign-up's mode and daily cap (self-serve step 6c, SS-6c.1, SS-6c.2). */
  @Put('settings/signup')
  setSignupSettings(
    @Body() dto: SignupSettingsDto,
    @Req() req: Request,
  ): Promise<PlatformSettings> {
    return this.usage.setSignupSettings(dto, req.ip ?? 'unknown');
  }

  /** Jantrik's bKash number, or null (self-serve step 5b, SS-5b.1). */
  @Put('settings/bkash-number')
  setBkashNumber(@Body() dto: BkashNumberDto, @Req() req: Request): Promise<PlatformSettings> {
    return this.usage.setBkashNumber(dto.bkashNumber, req.ip ?? 'unknown');
  }
}
