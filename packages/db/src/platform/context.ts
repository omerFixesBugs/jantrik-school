import { asTransactionClient, type PrismaClient } from '../client.js';
import type { TenantTx, TxOptions } from '../tenancy/context.js';
import {
  assertPinnedLevel,
  pinnedTransactionOptions,
  type ReportedLevel,
} from '../tenancy/isolation.js';

const TOKEN_HASH_RE = /^[0-9a-f]{64}$/;

/** A platform transaction's options: no snapshot, and never an isolation level (MD-31). */
export type PlatformTxOptions = Pick<TxOptions, 'timeout' | 'maxWait'>;

/**
 * Run `fn` in one transaction as a platform admin: `app.platform_session` is the session
 * token's hash. Only the platform_* SECURITY DEFINER functions read it, and they refuse unless
 * it names a live session of an active admin. No tenant is set, so tenant tables show nothing.
 * READ COMMITTED, stated by the transaction and read back as withContext does (MD-31).
 */
export async function withPlatformSession<T>(
  prisma: PrismaClient,
  tokenHash: string,
  fn: (tx: TenantTx) => Promise<T>,
  options?: PlatformTxOptions,
): Promise<T> {
  const { prisma: transactionOptions } = pinnedTransactionOptions(options, false);
  if (!TOKEN_HASH_RE.test(tokenHash)) throw new TypeError('Invalid platform session hash');
  return prisma.$transaction(async (raw) => {
    const tx = asTransactionClient(raw);
    const [here] = await tx.$queryRaw<ReportedLevel[]>`
      SELECT set_config('app.platform_session', ${tokenHash}, true) IS NOT NULL AS session,
             pg_catalog.current_setting('transaction_isolation') AS level,
             pg_catalog.current_setting('transaction_read_only') AS read_only`;
    assertPinnedLevel(here, false);
    return fn(tx);
  }, transactionOptions);
}
