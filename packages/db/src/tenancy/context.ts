import { createHash, createHmac } from 'node:crypto';
import { asTransactionClient, type PrismaClient, type TransactionClient } from '../client.js';
import { assertPinnedLevel, pinnedTransactionOptions, type ReportedLevel } from './isolation.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(kind: string, value: string): void {
  if (!UUID_RE.test(value)) {
    throw new TypeError(`Invalid ${kind} id: ${JSON.stringify(value)}`);
  }
}

export function assertTenantId(tenantId: string): void {
  assertUuid('tenant', tenantId);
}

/** Transaction client handed to `withTenant` / `withContext` callbacks. */
export type TenantTx = TransactionClient;

/** RLS context: the institute and/or the person. Unset means "nothing visible". */
export interface DbContext {
  tenantId?: string | null;
  userId?: string | null;
  /**
   * A kiosk login's request (phase 2 item 9c): the login (`kiosk_credentials.id`), with its
   * institute and no person. Never a job's context: the checks that let a job through refuse it.
   */
  kioskCredentialId?: string | null;
}

/**
 * Who a signed context is for (docs/database.md → The request context): a person (`userId`, maybe
 * an institute), a job of ours (an institute and no one), or a kiosk login (an institute and the
 * login, no person). The database tells them apart (`app_current_is_job()`,
 * `app_current_kiosk_credential_id()`), so a check that lets our own jobs through without a person
 * never lets a kiosk login's request through.
 */
export type ContextKind = 'person' | 'job' | 'kiosk';

/** The kind `context` is signed as; null for no context. TypeError for a mixed one. */
export function contextKind(context: DbContext): ContextKind | null {
  const { tenantId, userId, kioskCredentialId } = context;
  if (kioskCredentialId) {
    if (!tenantId || userId) {
      throw new TypeError('A kiosk login context names its institute and no person');
    }
    return 'kiosk';
  }
  if (userId) return 'person';
  return tenantId ? 'job' : null;
}

/**
 * A context transaction's options. Its isolation level is not one of them (MD-31): it is READ
 * COMMITTED, stated by the transaction itself, whatever the database's default says
 * (`isolation.ts`). Any other option is refused (TypeError) before a transaction opens.
 */
export interface TxOptions {
  timeout?: number;
  maxWait?: number;
  /**
   * The one exception (X1-d): one read-only REPEATABLE READ snapshot, so the full export reads
   * every table as of one moment and can write nothing (docs/exit.md). Nothing else may use it:
   * a path that locks and then reads, or writes, needs READ COMMITTED.
   */
  snapshot?: boolean;
}

// ───────────── The request context key (P1-J8) ─────────────
// The database believes a context only when it is signed with this key for the very transaction
// it is used in (docs/database.md → The request context). The key lives in the database
// (app_context_key, made by its migration); a process reads it once, through a source it
// registers at start-up: the API and the worker through the password-login login
// (`loadRequestContextKey`, LoginPrismaService), the seed and the tests as the schema owner
// (`loadRequestContextKeyAsOwner`). Every signed transaction also reads the database's key
// fingerprint (`app_context_key_id()`) and reloads the key once when it changed (a database reset
// or restored under a running process).

/** Where this process gets the request context key. */
export type RequestContextKeySource = () => Promise<Uint8Array>;

interface LoadedKey {
  key: Buffer;
  /** The fingerprint `app_context_key_id()` returns for this key. */
  id: string;
}

let keySource: RequestContextKeySource | null = null;
let keyPromise: Promise<LoadedKey> | null = null;

/** The key's one-way fingerprint, as `app_context_key_id()` computes it in the database. */
export function requestContextKeyId(key: Uint8Array): string {
  return createHash('sha256')
    .update('jantrik request context key id:', 'utf8')
    .update(key)
    .digest('hex');
}

/**
 * Register where the request context key comes from. Called once at start-up (the API's
 * LoginPrismaService constructor, the seed, the test setup); a later call replaces the source and
 * forgets a key already loaded.
 */
export function setRequestContextKeySource(source: RequestContextKeySource): void {
  keySource = source;
  keyPromise = null;
}

/**
 * The request context key, loaded once from the registered source. Rejects when no source is
 * registered, or the source fails (a failed load is tried again on the next call).
 */
export async function requestContextKey(): Promise<Buffer> {
  return (await loadedKey()).key;
}

function loadedKey(): Promise<LoadedKey> {
  if (keyPromise) return keyPromise;
  const source = keySource;
  if (!source) {
    return Promise.reject(
      new Error(
        'The request context key is not loaded: register its source at start-up ' +
          '(setRequestContextKeySource, docs/database.md → The request context).',
      ),
    );
  }
  const loading = source().then((raw) => {
    const key = Buffer.from(raw);
    if (key.length < 32) throw new Error('The request context key is too short.');
    return { key, id: requestContextKeyId(key) };
  });
  keyPromise = loading;
  loading.catch(() => {
    if (keyPromise === loading) keyPromise = null;
  });
  return loading;
}

/** Forget `stale` (unless another caller already replaced it) and load the key again. */
async function reloadKey(stale: LoadedKey): Promise<LoadedKey> {
  const current = keyPromise ? await keyPromise.catch(() => null) : null;
  if (current && current !== stale) return current;
  keyPromise = null;
  return loadedKey();
}

/**
 * Read the key through `auth_context_key()`, which only the password-login login
 * (jantrik_login_app, DATABASE_LOGIN_URL) may run.
 */
export async function loadRequestContextKey(loginClient: PrismaClient): Promise<Buffer> {
  const [row] = await loginClient.$queryRaw<{ key: Uint8Array | null }[]>`
    SELECT public.auth_context_key() AS key`;
  if (!row?.key) throw new Error('auth_context_key() returned no key: run the migrations.');
  return Buffer.from(row.key);
}

/** Read the key from its table as the schema owner (DATABASE_MIGRATION_URL): seed and tests. */
export async function loadRequestContextKeyAsOwner(ownerClient: PrismaClient): Promise<Buffer> {
  const [row] = await ownerClient.$queryRaw<{ key: Uint8Array }[]>`
    SELECT key FROM public.app_context_key WHERE id = 1`;
  if (!row?.key) throw new Error('app_context_key has no key: run the migrations.');
  return Buffer.from(row.key);
}

/**
 * What a signed context names: its kind, the institute, the person, the kiosk login, and the
 * transaction it is valid in.
 */
export interface SignedContextParts {
  /** Derived from the ids when left out (contextKind); the tests give one to forge mixed values. */
  kind?: ContextKind;
  tenantId: string | null;
  userId: string | null;
  kioskCredentialId?: string | null;
  /** `pg_backend_pid()` of the transaction's connection. */
  pid: string;
  /** The transaction's start (`now()`), in microseconds since 1970, as decimal digits. */
  startedMicros: string;
}

/**
 * The value of `app.context`: `v2:<kind>:<tenant>:<user>:<kiosk login>:<pid>:<µs>:<HMAC-SHA256
 * hex>`. Exported for the tests; the app only signs through `withContext`.
 */
export function signRequestContext(key: Uint8Array, parts: SignedContextParts): string {
  const message = [
    'v2',
    parts.kind ?? contextKind(parts) ?? '',
    parts.tenantId?.toLowerCase() ?? '',
    parts.userId?.toLowerCase() ?? '',
    parts.kioskCredentialId?.toLowerCase() ?? '',
    parts.pid,
    parts.startedMicros,
  ].join(':');
  return `${message}:${createHmac('sha256', key).update(message, 'utf8').digest('hex')}`;
}

/**
 * Sign and set the context for the transaction `tx` runs in. The same round trip reads the
 * database's key fingerprint (when it is not the loaded key's, the key is loaded again once), the
 * transaction's isolation level (MD-31: refused unless READ COMMITTED, or the read-only snapshot),
 * and whether the transaction is fresh: nothing written yet (no transaction id) and no cursor
 * declared in it. A transaction that is not fresh was left open on the connection by someone else
 * (an SQL injection's `BEGIN; DECLARE … WITH HOLD`; the pool closes such connections, this is the
 * second line): signing it would hand that someone this request's context. Refused, so it rolls
 * back.
 */
async function setSignedContext(
  tx: TenantTx,
  loaded: LoadedKey,
  context: {
    kind: ContextKind;
    tenantId: string | null;
    userId: string | null;
    kioskCredentialId: string | null;
  },
  snapshot: boolean,
): Promise<void> {
  const [here] = await tx.$queryRaw<
    ({ pid: string; started: string; key_id: string | null; fresh: boolean } & ReportedLevel)[]
  >`
    SELECT pg_catalog.pg_backend_pid()::text AS pid,
           (extract(epoch FROM pg_catalog.now()) * 1000000)::bigint::text AS started,
           public.app_context_key_id() AS key_id,
           pg_catalog.txid_current_if_assigned() IS NULL
             AND NOT EXISTS (SELECT FROM pg_catalog.pg_cursors c
                             WHERE c.creation_time >= pg_catalog.now()) AS fresh,
           pg_catalog.current_setting('transaction_isolation') AS level,
           pg_catalog.current_setting('transaction_read_only') AS read_only`;
  if (!here) throw new Error('Could not read the transaction to sign its context.');
  if (!here.fresh) {
    throw new Error(
      'Refusing to sign the request context: this transaction was not fresh (a transaction or ' +
        'cursor left open on the connection; docs/database.md → The request context).',
    );
  }
  assertPinnedLevel(here, snapshot);
  let key = loaded;
  if (here.key_id !== key.id) {
    key = await reloadKey(key);
    if (here.key_id !== key.id) {
      throw new Error(
        'The request context key of the database is not the one this process can read ' +
          '(docs/database.md → The request context).',
      );
    }
  }
  const value = signRequestContext(key.key, {
    ...context,
    pid: here.pid,
    startedMicros: here.started,
  });
  await tx.$executeRaw`SELECT pg_catalog.set_config('app.context', ${value}, true)`;
}

/**
 * Run `fn` in one transaction with the given RLS context.
 *
 * The context is signed for this transaction (its connection's backend and its start) and set
 * with `set_config(name, value, true)`, the parameter-safe form of `SET LOCAL`: it lasts only until
 * the transaction ends, so pooled connections never leak a tenant or user to the next request,
 * and no SQL in the transaction can replace it with another person or institute (P1-J8).
 * Use this for any multi-step unit of work and for raw SQL.
 *
 * The transaction runs READ COMMITTED, stated before anything else, whatever the database's,
 * role's or session's default (MD-31), and read back before fn runs; `{ snapshot: true }` (the
 * export only) makes it one read-only REPEATABLE READ snapshot instead. `isolation.ts` says why.
 */
export async function withContext<T>(
  prisma: PrismaClient,
  context: DbContext,
  fn: (tx: TenantTx) => Promise<T>,
  options?: TxOptions,
): Promise<T> {
  const { prisma: transactionOptions, snapshot } = pinnedTransactionOptions(options, true);
  const { tenantId, userId, kioskCredentialId } = context;
  if (tenantId) assertUuid('tenant', tenantId);
  if (userId) assertUuid('user', userId);
  if (kioskCredentialId) assertUuid('kiosk login', kioskCredentialId);
  const kind = contextKind(context);
  // Loaded before the transaction opens, so a first load never holds a connection.
  const key = kind ? await loadedKey() : null;
  return prisma.$transaction(async (raw) => {
    const tx = asTransactionClient(raw);
    // Read-only from its first statement: nothing in the snapshot can write (X1-d).
    if (snapshot) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    if (key && kind) {
      const signed = {
        kind,
        tenantId: tenantId || null,
        userId: userId || null,
        kioskCredentialId: kioskCredentialId || null,
      };
      await setSignedContext(tx, key, signed, snapshot);
    } else {
      // No context: an empty one for this transaction, so a value an injection stored for the
      // session (SET without LOCAL) is never read here (P1-J8 review round 2). The same round
      // trip reads the isolation level back (MD-31).
      const [here] = await tx.$queryRaw<ReportedLevel[]>`
        SELECT pg_catalog.set_config('app.context', '', true) AS context,
               pg_catalog.current_setting('transaction_isolation') AS level,
               pg_catalog.current_setting('transaction_read_only') AS read_only`;
      assertPinnedLevel(here, snapshot);
    }
    return fn(tx);
  }, transactionOptions);
}

/** `withContext` with only a tenant. */
export async function withTenant<T>(
  prisma: PrismaClient,
  tenantId: string,
  fn: (tx: TenantTx) => Promise<T>,
  options?: TxOptions,
): Promise<T> {
  assertTenantId(tenantId);
  return withContext(prisma, { tenantId }, fn, options);
}

type ModelDelegates = Record<string, Record<string, (args: unknown) => Promise<unknown>>>;

/**
 * A client whose every model operation runs in its own short transaction scoped to `tenantId`
 * (a `withTenant` per call). Convenient for single queries (`db.student.findMany()`); for several
 * related writes use `withTenant` so they share one transaction. Raw queries (`$queryRaw`) are
 * NOT scoped by this extension — use `withTenant` for those.
 */
export function tenantClient(prisma: PrismaClient, tenantId: string) {
  assertTenantId(tenantId);
  return prisma.$extends({
    name: 'tenant-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args }) {
          const delegate = model.charAt(0).toLowerCase() + model.slice(1);
          return withTenant(prisma, tenantId, (tx) => {
            const target = (tx as unknown as ModelDelegates)[delegate];
            if (typeof target?.[operation] !== 'function') {
              throw new Error(`tenantClient: no ${delegate}.${operation}`);
            }
            return target[operation](args);
          });
        },
      },
    },
  });
}

export type TenantClient = ReturnType<typeof tenantClient>;
