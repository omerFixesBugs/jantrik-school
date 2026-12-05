// The isolation level of every transaction the app opens (MD-31; docs/database.md → Querying).
// Internal to this package: withContext and withPlatformSession use it; it is not exported.
//
// READ COMMITTED, always. Several money paths take a lock and read after it: a fund's row (MD-27),
// the fees TrxID check (MD26-e), boarding seats and memberships (MB-24). That is right only when
// each statement sees what committed before it. At REPEATABLE READ or SERIALIZABLE the snapshot is
// taken at the transaction's first statement, so the read after the lock would miss what committed
// during the wait. The level is therefore never left to `default_transaction_isolation` (of the
// server, the database, the role or the session):
//
// - every transaction states it: Prisma's pg adapter sends `BEGIN`, then
//   `SET TRANSACTION ISOLATION LEVEL …`, before the callback runs, so before the context is signed;
// - withContext and withPlatformSession read it back in the round trip that sets their context
//   (no extra round trip) and refuse to run fn at any other level, so a driver or Prisma version
//   that stopped sending it fails closed;
// - createPrismaClient also makes READ COMMITTED every connection's default and every bare
//   `$transaction`'s level (client.ts).
//
// The one exception is the institute export's snapshot (X1-d, `{ snapshot: true }`): REPEATABLE
// READ and read-only from its first statement, so it sees one moment and writes nothing. No caller
// may ask for another level: `isolationLevel` is not an option, and any option but `timeout`,
// `maxWait` and (withContext only) `snapshot` is refused before a transaction opens.

/** The options withContext takes (TxOptions); withPlatformSession takes them without `snapshot`. */
interface AskedOptions {
  timeout?: number;
  maxWait?: number;
  snapshot?: boolean;
}

/** What Prisma's `$transaction` is given. */
export interface PinnedTransactionOptions {
  timeout?: number;
  maxWait?: number;
  isolationLevel: 'ReadCommitted' | 'RepeatableRead';
}

const WHY =
  "every transaction runs READ COMMITTED, and the only other is the export's read-only " +
  "snapshot, withContext's snapshot option, for the export's job only (MD-31, " +
  'docs/database.md → Querying)';

/**
 * Prisma's options for one transaction of withContext (`allowSnapshot`) or withPlatformSession.
 * Throws a TypeError, before any transaction opens, for any other option (`isolationLevel`
 * included, whatever its value) and for a `snapshot` that is not true or false.
 */
export function pinnedTransactionOptions(
  options: AskedOptions | undefined,
  allowSnapshot: boolean,
): { prisma: PinnedTransactionOptions; snapshot: boolean } {
  const asked: Record<string, unknown> = { ...options };
  for (const key of Object.keys(asked)) {
    const known = key === 'timeout' || key === 'maxWait' || (allowSnapshot && key === 'snapshot');
    if (!known) throw new TypeError(`Transaction option "${key}" is not accepted: ${WHY}.`);
  }
  const wanted = asked['snapshot'];
  if (wanted !== undefined && typeof wanted !== 'boolean') {
    throw new TypeError(`Transaction option "snapshot" must be true or false (MD-31).`);
  }
  const snapshot = wanted === true;
  const prisma: PinnedTransactionOptions = {
    isolationLevel: snapshot ? 'RepeatableRead' : 'ReadCommitted',
  };
  if (options?.timeout !== undefined) prisma.timeout = options.timeout;
  if (options?.maxWait !== undefined) prisma.maxWait = options.maxWait;
  return { prisma, snapshot };
}

/**
 * What a transaction reports about itself: `current_setting('transaction_isolation')` and
 * `current_setting('transaction_read_only')`, read in the round trip that sets its context.
 */
export interface ReportedLevel {
  level: string;
  read_only: string;
}

/**
 * Refuses (throws, so the transaction rolls back before fn runs) unless the transaction runs as
 * pinned: READ COMMITTED, or for the snapshot REPEATABLE READ and read-only.
 */
export function assertPinnedLevel(reported: ReportedLevel | undefined, snapshot: boolean): void {
  if (snapshot) {
    if (reported?.level === 'repeatable read' && reported.read_only === 'on') return;
    throw new Error(
      'Refusing to run: this transaction is not a REPEATABLE READ snapshot, read-only ' +
        `(${reported?.level ?? 'unknown'}, read only ${reported?.read_only ?? 'unknown'}; MD-31, ` +
        'docs/database.md → Querying).',
    );
  }
  if (reported?.level === 'read committed') return;
  throw new Error(
    `Refusing to run: this transaction is not READ COMMITTED (${reported?.level ?? 'unknown'}; ` +
      'MD-31, docs/database.md → Querying).',
  );
}
