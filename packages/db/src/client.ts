import { PrismaPg } from '@prisma/adapter-pg';
import type * as runtime from '@prisma/client/runtime/client';
import pg from 'pg';
import { parse as parseConnectionString } from 'pg-connection-string';
import {
  PrismaClient as GeneratedPrismaClient,
  type AttendanceDevice,
  type Prisma,
} from './generated/prisma/client.js';

/**
 * Columns every client leaves out of its reads unless a query asks for them (P1-J). The app
 * login may not SELECT `users.password_hash` (docs/database.md → users), so a read or an update
 * that returned the whole row would be refused by the database; with the column omitted, Prisma
 * never names it. The owner login can still read it with `omit: { passwordHash: false }` on one
 * query (tests only).
 *
 * An institute's encrypted gateway credentials (sprint 1 P7a) likewise: only the API's
 * PaymentCredentialsService asks for them (`select`), so no other read ever carries them.
 *
 * A Hikvision terminal's key hash and digest HA1 (phase 2 item 10a): the app login writes them
 * (a new key) but may not SELECT them (docs/database.md → Devices); only the receiver's
 * ingest_hik_* functions read them.
 */
export const CLIENT_OMIT = {
  user: { passwordHash: true },
  paymentGatewayAccount: { credentialsCiphertext: true },
  attendanceDevice: { hikKeyHash: true, hikDigestHa1: true },
} as const satisfies Prisma.GlobalOmitConfig;

/**
 * An attendance device as every client reads it: without the Hikvision key hash and HA1, which
 * CLIENT_OMIT leaves out (the app login may not read them). Use it instead of the generated
 * `AttendanceDevice`, which names them.
 */
export type AttendanceDeviceRow = Omit<AttendanceDevice, keyof typeof CLIENT_OMIT.attendanceDevice>;

/** The Prisma client of this package: always built by `createPrismaClient`, so `CLIENT_OMIT` applies. */
export type PrismaClient = GeneratedPrismaClient<never, typeof CLIENT_OMIT>;

/** The client a `$transaction` callback receives. */
export type TransactionClient = Omit<PrismaClient, runtime.ITXClientDenyList>;

/**
 * The client a `$transaction` callback receives, as this package types it. Prisma types that
 * client without the global omit (`Omit<PrismaClient, …>` of the default options; at run time it
 * is the same client, omit included), and letting tsc compare the two structurally instantiates
 * every model's delegate: ~4 million types, over CI's 4 GB heap. A cast, never a comparison.
 */
export const asTransactionClient = (tx: unknown): TransactionClient => tx as TransactionClient;

/** Connection pool settings a caller may set (node-postgres; none by default). */
export interface PoolOptions {
  /**
   * How long getting a connection may take before it fails (default: no limit): opening a new
   * one, and also waiting for a free one while the pool is full (at most 10 connections).
   */
  connectionTimeoutMillis?: number;
  /** TCP keep-alive on the pool's connections (default: off). */
  keepAlive?: boolean;
  /**
   * Idle time before the first keep-alive probe. Without it node-postgres passes 0, which keeps
   * the operating system's default (about 2 hours on Linux and Windows).
   */
  keepAliveInitialDelayMillis?: number;
  /**
   * Milliseconds a statement may run before the server cancels it (error 57014; default: no
   * limit). Sent when each connection opens, so the server enforces it.
   */
  statement_timeout?: number;
  /** Most connections in the pool (default 10). */
  max?: number;
}

type StatusClient = pg.PoolClient & { getTransactionStatus?: () => string | null };

/**
 * A pool that never hands a connection out again with a transaction still open (P1-J8 review).
 * SQL sent outside a Prisma transaction may hold several statements; an injection there could end
 * with `BEGIN; DECLARE c CURSOR WITH HOLD FOR …`, leaving its transaction open when the connection
 * goes back to the pool. The next request's BEGIN would only warn, its signed context would sign
 * the attacker's transaction, and the cursor would be filled at its COMMIT with that request's
 * data. On release, a connection that is not idle (`I`: no transaction) is closed instead of
 * pooled. `onDiscard` is told (tests count it).
 */
export function guardedPool(
  config: pg.PoolConfig,
  onDiscard?: (status: string | null) => void,
): pg.Pool {
  const pool = new pg.Pool(config);
  pool.on('release', (err: Error | undefined, client: StatusClient) => {
    if (err) return; // pg-pool closes a client released with an error itself
    const status = client.getTransactionStatus?.() ?? null;
    if (status === 'I') return;
    onDiscard?.(status);
    // Marks it ending before pg-pool decides: it is removed, never handed out again.
    client.end().catch(() => undefined);
  });
  return pool;
}

/**
 * PrismaPg whose every connect (the first one, and any after a `$disconnect`) builds a fresh
 * guarded pool, and whose `$disconnect` ends it.
 */
class GuardedPrismaPg extends PrismaPg {
  constructor(private readonly poolConfig: pg.PoolConfig) {
    super(poolConfig);
  }

  override connect(): ReturnType<PrismaPg['connect']> {
    return new PrismaPg(guardedPool(this.poolConfig), { disposeExternalPool: true }).connect();
  }
}

/**
 * Every connection's default isolation level (MD-31, tenancy/isolation.ts): READ COMMITTED, sent
 * in the connection's start-up packet. A start-up option wins over `default_transaction_isolation`
 * set on the server, the database or the role, so a statement outside any transaction (the device
 * receiver's ingest_* calls, which lock a device row and read after it; the logins' lookups) runs
 * READ COMMITTED as well. A later `SET` in the session (what an SQL injection could leave on a
 * pooled connection) still changes the default for such statements; transactions state their
 * level themselves (`transactionOptions` below, and withContext). A connection pooler in front of
 * Postgres must pass `options` through (PgBouncer: not by default).
 */
const READ_COMMITTED_AT_CONNECT = String.raw`-c default_transaction_isolation=read\ committed`;

/** Ours after the options the connection would have had without us (none: ours alone). */
const withReadCommitted = (own: string | undefined): string =>
  own ? `${own} ${READ_COMMITTED_AT_CONNECT}` : READ_COMMITTED_AT_CONNECT;

/**
 * The pool's settings, with READ COMMITTED at connect. node-postgres reads `options` from the
 * connection string over the config's, and the config's over PGOPTIONS (an empty one counts as
 * none). Every string is parsed here by node-postgres' own parser (pg-connection-string, the
 * version pg uses), so we find its options as node-postgres would (an encoded name, a string the
 * WHATWG URL parser refuses); a string it cannot read throws here. A string without options is
 * passed as it is, with ours after PGOPTIONS. From a string with options (empty or not), only
 * those move into the config, with ours after them: the string stays the string, so node-postgres
 * still reads its other parameters as connection parameters, never as pool or client settings
 * (review rounds 1 and 2 of #67).
 */
function poolConfig(connectionString: string, pool: PoolOptions): pg.PoolConfig {
  const { options, ...fields } = parseConnectionString(connectionString);
  if (options === undefined) {
    return {
      connectionString,
      ...pool,
      options: withReadCommitted(process.env['PGOPTIONS']),
    };
  }
  return {
    connectionString: withoutOptions(connectionString, fields),
    ...pool,
    options: withReadCommitted(options || process.env['PGOPTIONS']),
  };
}

/** A query parameter's name, decoded as URLSearchParams decodes it (`+` is a space). */
function parameterName(pair: string): string {
  const name = pair.split('=', 1)[0]!.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Every field the parser gives, in one comparable text. */
const fieldsText = (fields: object): string =>
  JSON.stringify(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * The connection string without its `options` parameters, whatever the spelling of their name.
 * Checked by parsing it again: no options left, and every other field node-postgres reads exactly
 * as before; otherwise it throws rather than hand over a string whose options would replace ours.
 */
function withoutOptions(connectionString: string, fields: object): string {
  const hash = connectionString.indexOf('#');
  const head = hash < 0 ? connectionString : connectionString.slice(0, hash);
  const fragment = hash < 0 ? '' : connectionString.slice(hash);
  const query = head.indexOf('?');
  const kept =
    query < 0
      ? []
      : head
          .slice(query + 1)
          .split('&')
          .filter((pair) => parameterName(pair) !== 'options');
  const stripped =
    (query < 0 ? head : head.slice(0, query)) +
    (kept.length > 0 ? `?${kept.join('&')}` : '') +
    fragment;
  const { options, ...again } = parseConnectionString(stripped);
  if (options !== undefined || fieldsText(again) !== fieldsText(fields)) {
    throw new Error(
      'Could not take the options out of a database connection string (MD-31): give them ' +
        'unencoded as ?options=…, or in PGOPTIONS.',
    );
  }
  return stripped;
}

/** Create a Prisma client bound to the given Postgres connection string. */
export function createPrismaClient(connectionString: string, pool: PoolOptions = {}): PrismaClient {
  return new GeneratedPrismaClient({
    adapter: new GuardedPrismaPg(poolConfig(connectionString, pool)),
    omit: CLIENT_OMIT,
    // Every `$transaction` states READ COMMITTED unless it names a level (MD-31): only
    // withContext's snapshot does (tenancy/isolation.ts; a code scan keeps it so).
    transactionOptions: { isolationLevel: 'ReadCommitted' },
  });
}
