import { isIP } from 'node:net';

/**
 * Settings a production server must never start with (NODE_ENV=production only; development and
 * tests are untouched). The API (env.ts), its worker and the device receiver (ingest-env.ts) apply
 * them at startup. Every rule is explained in docs/deploy.md → "Environment checks".
 */

export interface EnvProblem {
  path: string;
  message: string;
}

/**
 * Express `trust proxy` values that believe any client's X-Forwarded-For: `true`, or a range that
 * holds every address (`0.0.0.0/0`, `::/0`). A client could then claim any address: a school's
 * trusted one, or a fresh one per request past every per-address limit.
 */
export function trustsAnyClient(value: string): boolean {
  const parts = value
    .toLowerCase()
    .split(',')
    .map((p) => p.trim());
  return parts.some((p) => p === 'true' || p.endsWith('/0'));
}

/**
 * The receiver's `trust proxy` in production: `false`, or a comma list of exact IPv4 or IPv6
 * addresses (Caddy's, 172.29.80.2 in the compose file). Port 4080 stays open to direct callers
 * beside Caddy (docs/deploy.md → Attendance devices), so a hop count would believe whoever
 * connects, and a range or a preset (`uniquelocal` holds Docker's 172.16/12 gateways, the userland
 * proxy's address) a direct caller too: either could choose its own address, a school's trusted one
 * included.
 */
export function isExactProxyList(value: string): boolean {
  if (value === 'false') return true;
  return value.split(',').every((part) => {
    const address = part.trim();
    return isIP(address) !== 0 && !address.includes('%');
  });
}

const INGEST_TRUST_PROXY_MESSAGE =
  "INGEST_TRUST_PROXY must be false or the exact addresses of the proxies in front of the receiver (Caddy's: 172.29.80.2 in the compose file), comma-separated, in production: a hop count, a range, a preset (loopback, uniquelocal) or true would let a direct caller on port 4080 claim any address, a school's trusted one included";

const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0|\[::\])$/i;

/**
 * A browser origin as browsers send it in `Origin` (scheme, lower-case host, port when not the
 * default; no trailing slash), or null when `value` is not exactly an origin. A login, a path, a
 * query or a fragment makes it no origin: `URL.origin` would silently drop them, and
 * `https://app.example@evil.example` would become `https://evil.example`.
 */
export function normaliseOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  return url.origin === 'null' ? null : url.origin;
}

/** Where the API is on the web app's origin (plan C, PC-1): Caddy and Next's rewrite strip it. */
export const API_PATH = '/api';

/**
 * API_PUBLIC_URL as the payments code uses it: an origin (as {@link normaliseOrigin}) followed by
 * exactly `/api` (a trailing slash dropped), or null when it is anything else: another path (case
 * included), none, a login, a query or a fragment (plan C, C7).
 */
export function normaliseApiPublicUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== API_PATH && url.pathname !== `${API_PATH}/`) return null;
  return url.origin === 'null' ? null : `${url.origin}${API_PATH}`;
}

/** Why a browser origin may not be allowed in production, or null when it may. */
export function unsafeOrigin(origin: string): string | null {
  if (origin === '*') return 'a wildcard';
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return 'not a URL';
  }
  if (normaliseOrigin(origin) === null) return 'not an origin (scheme, host and port only)';
  if (url.protocol !== 'https:') return 'not https';
  if (LOCAL_HOST.test(url.hostname) || url.hostname.endsWith('.localhost')) {
    return 'a local address';
  }
  return null;
}

/**
 * Marks of example, development and test values (.env.example, deploy/.env.prod.example, CI and
 * the test configs): a secret carrying one was copied, not generated. The same list as
 * deploy/compose.sh and deploy/postgres/create-roles.sh.
 */
const PLACEHOLDER =
  /change[-_ ]?me|dev[-_]only|test[-_]only|ci[-_]only|dev_password|ci_password|placeholder|example/i;

export const isPlaceholderSecret = (value: string): boolean => PLACEHOLDER.test(value);

/** The login of a postgres:// or postgresql:// URL; null when the URL is not one or names none. */
export function databaseUser(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return null;
  return decodeURIComponent(parsed.username) || null;
}

/** The schema owner (migrations) and the cluster superuser: never a running service's login. */
const PRIVILEGED_DB_USERS = ['jantrik_owner', 'postgres'];

/** A runtime login that is missing, or privileged, or one of `refused`. */
export function databaseUrlProblem(
  path: string,
  url: string,
  refused: readonly string[] = PRIVILEGED_DB_USERS,
): EnvProblem | null {
  const user = databaseUser(url);
  if (!user) {
    return { path, message: `${path} must be a postgresql:// URL that names its login` };
  }
  if (refused.includes(user)) {
    return { path, message: `${path} must not log in as ${user} in production` };
  }
  return null;
}

/** Variables production must set itself: their defaults only suit a developer's machine. */
export function missingInProduction(
  config: Record<string, unknown>,
  keys: readonly string[],
): EnvProblem[] {
  return keys
    .filter((key) => typeof config[key] !== 'string' || (config[key] as string).trim() === '')
    .map((key) => ({ path: key, message: `${key} must be set in production` }));
}

/** Of `keys`, those the environment holds (non-empty), each refused with `why`. */
function givenInProduction(
  config: Record<string, unknown>,
  keys: readonly string[],
  why: (key: string) => string,
): EnvProblem[] {
  return keys
    .filter((key) => typeof config[key] === 'string' && (config[key] as string) !== '')
    .map((key) => ({ path: key, message: why(key) }));
}

/** At least this long: `openssl rand -hex 24` gives 48 characters. */
const MIN_PASSWORD = 24;

/**
 * A password inside a URL (REDIS_URL) that is an example value or short. A URL without one is
 * allowed: Redis reached only on a private network (the production compose always sets one).
 */
export function urlPasswordProblem(path: string, url: string): EnvProblem | null {
  let passwords: string[];
  try {
    const parsed = new URL(url);
    // ioredis also takes the password from the query string (?password=).
    passwords = [decodeURIComponent(parsed.password), parsed.searchParams.get('password') ?? ''];
  } catch {
    return null;
  }
  const weak = passwords.some(
    (p) => p !== '' && (p.length < MIN_PASSWORD || isPlaceholderSecret(p)),
  );
  if (!weak) return null;
  return {
    path,
    message: `${path} holds an example password or one under ${MIN_PASSWORD} characters: generate one (openssl rand -hex 24)`,
  };
}

/**
 * The schema owner's and the cluster superuser's credentials, and the roles' raw passwords: only
 * Postgres itself and the migrate step get them, never a running service.
 */
export const DATABASE_ADMIN_SECRETS = [
  'DATABASE_MIGRATION_URL',
  'POSTGRES_PASSWORD',
  'DB_OWNER_PASSWORD',
  'DB_APP_PASSWORD',
  'DB_PLATFORM_PASSWORD',
  'DB_INGEST_PASSWORD',
  'DB_LOGIN_PASSWORD',
] as const;

/**
 * Production must set these itself: their defaults (Redis on localhost, no proxy in front, the
 * platform on http://localhost:3000) suit a developer's machine only.
 */
export const API_PRODUCTION_REQUIRED = ['REDIS_URL', 'TRUST_PROXY', 'PLATFORM_ORIGINS'] as const;

/**
 * The owner's own SSLCommerz sandbox store (sprint 1 P7a): read by the two development commands
 * only (payments:sandbox-smoke, payments:load-sandbox), never by a server.
 */
export const SANDBOX_STORE_VARIABLES = [
  'SSLCOMMERZ_SANDBOX_STORE_ID',
  'SSLCOMMERZ_SANDBOX_STORE_PASSWORD',
] as const;

/** The API's (and the worker's) production rules on what its environment holds (raw). */
export function apiEnvironmentProblems(config: Record<string, unknown>): EnvProblem[] {
  return [
    ...missingInProduction(config, API_PRODUCTION_REQUIRED),
    ...givenInProduction(
      config,
      DATABASE_ADMIN_SECRETS,
      (key) =>
        `${key} must not be given to the API or the worker in production (only Postgres and the migrate step use it)`,
    ),
    ...givenInProduction(
      config,
      SANDBOX_STORE_VARIABLES,
      (key) =>
        `${key} must not be set in production (the sandbox store is for the development commands only)`,
    ),
  ];
}

/** The API values checked in production (env.ts, before its defaults are filled in). */
export interface ApiProductionEnv {
  SMS_PROVIDER: string;
  TRUST_PROXY: string;
  INGEST_TRUST_PROXY: string;
  INGEST_IN_PROCESS?: boolean | undefined;
  /** Normalised by env.ts. */
  PLATFORM_ORIGINS: string[];
  REDIS_URL: string;
  JWT_ACCESS_SECRET: string;
  OTP_PEPPER: string;
  PLATFORM_TOTP_KEY?: string | undefined;
  PAYMENT_CREDENTIALS_KEY?: string | undefined;
  DOCUMENT_CODE_KEY?: string | undefined;
  /** The web app's address: printed on every issued document's QR (sprint 1 P9a). */
  WEB_PUBLIC_URL?: string | undefined;
  EXPORT_FILES_KEY?: string | undefined;
  /** Normalised by env.ts (an origin then /api, when it is one). */
  API_PUBLIC_URL?: string | undefined;
  DATABASE_URL: string;
  DATABASE_PLATFORM_URL: string;
  DATABASE_LOGIN_URL: string;
  DATABASE_INGEST_URL?: string | undefined;
}

/** SMS providers for development and tests only (console prints codes, the others keep them). */
const DEV_SMS_PROVIDERS = ['console', 'memory', 'outbox'];

const SECRETS = [
  'JWT_ACCESS_SECRET',
  'OTP_PEPPER',
  'PLATFORM_TOTP_KEY',
  'PAYMENT_CREDENTIALS_KEY',
  'DOCUMENT_CODE_KEY',
  'EXPORT_FILES_KEY',
] as const;

/**
 * The API's (and the worker's) production rules. COOKIE_SECURE, DEV_LAN, JANTRIK_TEST_TODAY,
 * JANTRIK_TEST_TERMS_PUBLISHED, PLATFORM_TOTP_KEY and INGEST_PUBLIC_HOST are checked in env.ts
 * itself.
 */
export function apiProductionProblems(env: ApiProductionEnv): EnvProblem[] {
  const problems: EnvProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });

  if (DEV_SMS_PROVIDERS.includes(env.SMS_PROVIDER)) {
    add(
      'SMS_PROVIDER',
      `SMS_PROVIDER=${env.SMS_PROVIDER} is for development and tests only (it prints or keeps every code); use "none" until a real gateway is built`,
    );
  }
  if (trustsAnyClient(env.TRUST_PROXY)) {
    add(
      'TRUST_PROXY',
      "TRUST_PROXY must be false, a hop count (e.g. 1) or the proxy's address in production, never true: any client could claim any address",
    );
  }
  // Unused by the API in production (the receiver runs on its own), held to the receiver's rule.
  if (!isExactProxyList(env.INGEST_TRUST_PROXY)) {
    add('INGEST_TRUST_PROXY', INGEST_TRUST_PROXY_MESSAGE);
  }
  if (env.INGEST_IN_PROCESS) {
    add(
      'INGEST_IN_PROCESS',
      'INGEST_IN_PROCESS must not be true in production: the device receiver runs as its own process (ingest-main.js) without the API logins and secrets',
    );
  }
  if (env.PLATFORM_ORIGINS.length === 0) {
    add(
      'PLATFORM_ORIGINS',
      "PLATFORM_ORIGINS must list the platform's web origin (https://platform.<domain>)",
    );
  }
  for (const origin of env.PLATFORM_ORIGINS) {
    const why = unsafeOrigin(origin);
    if (why) {
      add(
        'PLATFORM_ORIGINS',
        `PLATFORM_ORIGINS must hold https origins only; "${origin}" is ${why}`,
      );
    }
  }
  if (env.API_PUBLIC_URL !== undefined) {
    // SSLCommerz posts the payer's browser and its notifications here (sprint 1 P7a): the web
    // app's own origin, under /api (plan C, C7), so it names a host Caddy serves.
    const base = normaliseApiPublicUrl(env.API_PUBLIC_URL);
    const origin = base === null ? null : base.slice(0, -API_PATH.length);
    const why = origin === null ? 'not an origin followed by /api' : unsafeOrigin(origin);
    const web = env.WEB_PUBLIC_URL === undefined ? null : normaliseOrigin(env.WEB_PUBLIC_URL);
    if (why) {
      add(
        'API_PUBLIC_URL',
        `API_PUBLIC_URL must be the web app's own https address followed by /api (https://app.<domain>/api); it is ${why}`,
      );
    } else if (web !== null && origin !== web) {
      add(
        'API_PUBLIC_URL',
        `API_PUBLIC_URL must be WEB_PUBLIC_URL's origin followed by /api (${web}${API_PATH}): Caddy serves the API on no other host`,
      );
    }
  }
  if (env.WEB_PUBLIC_URL !== undefined) {
    // Every issued document's QR holds WEB_PUBLIC_URL/v/<code>, for as long as the paper is kept
    // (sprint 1 P9a, review of #56, 2): only the web app's own https origin.
    const why = unsafeOrigin(env.WEB_PUBLIC_URL);
    if (why) {
      add(
        'WEB_PUBLIC_URL',
        `WEB_PUBLIC_URL must be the web app's own https address (https://app.<domain>, no path, query or fragment): it is printed on every document's QR; it is ${why}`,
      );
    }
  }
  const secrets = SECRETS.filter((key) => env[key] !== undefined);
  for (const key of secrets) {
    if (isPlaceholderSecret(env[key]!)) {
      add(key, `${key} is an example value: generate one (openssl rand -base64 48)`);
    }
  }
  for (const [i, a] of secrets.entries()) {
    for (const b of secrets.slice(i + 1)) {
      if (env[a] === env[b]) add(b, `${b} must differ from ${a}: one secret per purpose`);
    }
  }
  for (const key of [
    'DATABASE_URL',
    'DATABASE_PLATFORM_URL',
    'DATABASE_LOGIN_URL',
    'DATABASE_INGEST_URL',
  ] as const) {
    const url = env[key];
    if (url === undefined) continue;
    const problem = databaseUrlProblem(key, url);
    if (problem) problems.push(problem);
  }
  const redis = urlPasswordProblem('REDIS_URL', env.REDIS_URL);
  if (redis) problems.push(redis);
  return problems;
}

/** The device receiver's values checked in production (ingest-env.ts). */
export interface ReceiverProductionEnv {
  DATABASE_INGEST_URL: string;
  REDIS_URL: string;
  INGEST_TRUST_PROXY: string;
}

/**
 * The API's logins and secrets: the receiver, open to the internet without a login, must never be
 * given them (docs/decisions-pending.md → Deployment requirements, item 4).
 */
export const API_ONLY_SECRETS = [
  'DATABASE_URL',
  'DATABASE_PLATFORM_URL',
  'DATABASE_LOGIN_URL',
  'DATABASE_MIGRATION_URL',
  'JWT_ACCESS_SECRET',
  'OTP_PEPPER',
  'PLATFORM_TOTP_KEY',
  'PAYMENT_CREDENTIALS_KEY',
  'DOCUMENT_CODE_KEY',
  'EXPORT_FILES_KEY',
] as const;

/**
 * The device receiver's Redis user: its own keys and its queue only (deploy/redis/ingest-user.acl,
 * defined by the production compose from REDIS_INGEST_PASSWORD).
 */
export const INGEST_REDIS_USER = 'jantrik_ingest';

/** The user a redis:// URL logs in as ('' for none, i.e. Redis's default user). */
function redisUser(url: string): string {
  try {
    return decodeURIComponent(new URL(url).username);
  } catch {
    return '';
  }
}

/** The receiver's production rules on its parsed values. */
export function receiverProductionProblems(env: ReceiverProductionEnv): EnvProblem[] {
  const problems: EnvProblem[] = [];
  if (!isExactProxyList(env.INGEST_TRUST_PROXY)) {
    problems.push({ path: 'INGEST_TRUST_PROXY', message: INGEST_TRUST_PROXY_MESSAGE });
  }
  // Only its own login: never one that can choose an institute or run the platform functions.
  const problem = databaseUrlProblem('DATABASE_INGEST_URL', env.DATABASE_INGEST_URL, [
    ...PRIVILEGED_DB_USERS,
    'jantrik_app',
    'jantrik_platform_app',
    'jantrik_login_app',
  ]);
  if (problem) problems.push(problem);
  if (redisUser(env.REDIS_URL) !== INGEST_REDIS_USER) {
    problems.push({
      path: 'REDIS_URL',
      message: `REDIS_URL must log in as ${INGEST_REDIS_USER}, the receiver's own Redis user (redis://${INGEST_REDIS_USER}:<REDIS_INGEST_PASSWORD>@redis:6379): the default user could queue jobs the worker trusts`,
    });
  }
  const redis = urlPasswordProblem('REDIS_URL', env.REDIS_URL);
  if (redis) problems.push(redis);
  return problems;
}

/** The receiver's production rules on what its environment holds (raw, before parsing). */
export function receiverEnvironmentProblems(config: Record<string, unknown>): EnvProblem[] {
  const refused = [...new Set<string>([...API_ONLY_SECRETS, ...DATABASE_ADMIN_SECRETS])];
  return [
    ...missingInProduction(config, ['REDIS_URL']),
    ...givenInProduction(
      config,
      refused,
      (key) =>
        `${key} must not be given to the device receiver in production (it belongs to the API or the database)`,
    ),
  ];
}

/** Problems in the format of zod's prettifyError, so both read alike in the log. */
export const formatProblems = (problems: readonly EnvProblem[]): string =>
  problems.map((p) => `✖ ${p.message}\n  → at ${p.path}`).join('\n');
