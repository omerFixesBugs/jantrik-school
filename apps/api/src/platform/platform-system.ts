import { Injectable, Logger } from '@nestjs/common';
import type { PlatformGenerateResult } from '@jantrik/shared';
import { PlatformPrismaService } from './platform-prisma.service.js';

/** As the admin's button (`POST /platform/invoices/generate`): every institute in one transaction. */
const GENERATE_TX_TIMEOUT_MS = 60_000;

/**
 * The platform's system functions (self-serve step 3, SS-3.5; docs/platform.md → Database
 * access): platform actions no admin takes, recorded in the platform audit log as
 * `actor = SYSTEM` with their cause. Each runs one `platform_system_*` function in its own
 * transaction on the platform login, with no platform session set: those functions need none,
 * take nothing from the caller, and do one fixed thing. The transaction runs READ COMMITTED and
 * checks it (MD-31), as withPlatformSession's do.
 *
 * No route and no job here: step 5 adds the monthly invoice job (plans/self-serve-saas.md → 4c),
 * which calls `generateInvoices()`. The other system functions (the trial lapse and lift, the
 * self-serve sign-up, online payments) come with steps 4, 6 and 7 (SS-3.7).
 */
@Injectable()
export class PlatformSystemService {
  private readonly logger = new Logger(PlatformSystemService.name);

  constructor(private readonly prisma: PlatformPrismaService) {}

  /**
   * This month's invoices (Asia/Dhaka), issued today, for every institute that is due: the same
   * billing as the admin's button, and as idempotent (a second run creates none). Logs the
   * counts only, never an institute's name or id.
   */
  async generateInvoices(): Promise<PlatformGenerateResult> {
    const result = await this.prisma.client.$transaction(
      async (tx) => {
        // The billing locks each institute, then reads it: right only at READ COMMITTED. The
        // client states that level for every transaction (MD-31); read it back and refuse any
        // other before the function runs, as withPlatformSession does, so a driver or Prisma
        // change that stopped sending it fails closed (the review of #212).
        const [here] = await tx.$queryRaw<{ level: string }[]>`
          SELECT pg_catalog.current_setting('transaction_isolation') AS level`;
        if (here?.level !== 'read committed') {
          throw new Error(
            `Refusing to run: this transaction is not READ COMMITTED (${here?.level ?? 'unknown'}; ` +
              'MD-31, docs/database.md → Querying).',
          );
        }
        const [row] = await tx.$queryRaw<{ v: PlatformGenerateResult }[]>`
          SELECT public.platform_system_generate_invoices() AS v`;
        return row!.v;
      },
      { timeout: GENERATE_TX_TIMEOUT_MS, maxWait: 5_000 },
    );
    const skipped = Object.entries(result.skipped)
      .map(([reason, count]) => `${reason} ${count}`)
      .join(', ');
    this.logger.log(
      `Monthly invoices: ${result.created} created; skipped: ${skipped === '' ? 'none' : skipped}`,
    );
    return result;
  }
}
