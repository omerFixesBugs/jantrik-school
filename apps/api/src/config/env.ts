import { isoDateSchema } from '@jantrik/shared';
import { z } from 'zod';
import { ingestReceiverFields, positiveInt } from './ingest-env.js';
import {
  apiEnvironmentProblems,
  apiProductionProblems,
  formatProblems,
  normaliseApiPublicUrl,
  normaliseOrigin,
} from './production-env.js';

/**
 * Cloudflare's published Turnstile test secrets (always pass, always fail, already spent). Fine
 * for development; refused in production.
 */
export const TURNSTILE_TEST_SECRETS = [
  '1x0000000000000000000000000000000AA',
  '2x0000000000000000000000000000000AA',
  '3x0000000000000000000000000000000AA',
];

/** The receiver runs inside the API unless told otherwise; production runs it as its own process. */
const ingestInProcess = (env: { INGEST_IN_PROCESS?: boolean | undefined; NODE_ENV: string }) =>
  env.INGEST_IN_PROCESS ?? env.NODE_ENV !== 'production';

/**
 * Hosts a device can never dial (loopback, and the "any address" a server listens on): the setup
 * guide must not tell a school to use them.
 */
const UNDIALABLE_HOST = /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\]|0\.0\.0\.0|::|\[::\])$/i;

/** A plain-http address on this machine (the fake SSLCommerz of the tests and Playwright). */
function isLocalFakeUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'http:' &&
    /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname) &&
    !url.username &&
    !url.password
  );
}

/**
 * Environment variables the API needs. Validated once at startup. The stand-alone device receiver
 * has its own, smaller schema (ingest-env.ts).
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(4000),
    /**
     * The platform web app's origins (comma-separated): /platform/* answers only requests to
     * one of these hosts from that origin (PlatformAuthGuard, plan C, C5). Normalised (lower-case
     * host, no trailing slash). Required in production (https://platform.<domain>).
     */
    PLATFORM_ORIGINS: z
      .string()
      .default('http://localhost:3000')
      .transform((v, ctx) => {
        const origins: string[] = [];
        for (const entry of v
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean)) {
          const origin = normaliseOrigin(entry);
          if (origin === null) {
            ctx.addIssue({
              code: 'custom',
              message: `PLATFORM_ORIGINS: "${entry}" is not an origin (scheme, host and port only)`,
            });
            return z.NEVER;
          }
          origins.push(origin);
        }
        return origins;
      }),
    /** Express "trust proxy": false, true, a hop count, or a list of subnets. */
    TRUST_PROXY: z.string().default('false'),
    DATABASE_URL: z.string().min(1),
    /**
     * The platform module's own login (role jantrik_platform_app): the only role that may run the
     * platform_* functions. Same database as DATABASE_URL.
     */
    DATABASE_PLATFORM_URL: z.string().min(1),
    /**
     * The password login's own login (role jantrik_login_app): the only role that may look up a
     * password hash (the password lookup, P1-J; docs/auth.md). Same database as DATABASE_URL.
     */
    DATABASE_LOGIN_URL: z.string().min(1),
    /**
     * The device receiver's own login (role jantrik_ingest_app): the only role that may run the
     * ingest_* functions. Same database as DATABASE_URL. Required when the receiver runs in this
     * process; the API itself never uses it.
     */
    DATABASE_INGEST_URL: z.string().min(1).optional(),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    /** BullMQ key prefix, so several environments can share one Redis. */
    QUEUE_PREFIX: z.string().min(1).default('jantrik'),

    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    /** HMAC key for OTP codes stored in Redis. */
    OTP_PEPPER: z.string().min(32, 'OTP_PEPPER must be at least 32 characters'),
    /**
     * Encrypts platform admins' TOTP secrets and keys their backup-code hashes. Required in
     * production; elsewhere one is derived from OTP_PEPPER when unset. Changing it invalidates
     * every enrolment (re-enrol through `pnpm platform:admin reset-2fa`).
     */
    PLATFORM_TOTP_KEY: z
      .string()
      .min(32, 'PLATFORM_TOTP_KEY must be at least 32 characters')
      .optional(),
    /** Set the refresh cookie's Secure flag. Browsers accept Secure cookies on http://localhost. */
    COOKIE_SECURE: z.stringbool().default(true),
    /**
     * Development only: allow the web app on a private LAN address (a phone on the same Wi-Fi,
     * http://<private IP>:3000): the refresh cookie without Secure (plain http) and the platform's
     * LAN rule (platform-origin.ts). Refused in any other NODE_ENV. See src/config/dev-lan.ts.
     */
    DEV_LAN: z.stringbool().default(false),
    /**
     * `console` logs codes (development only); `memory` keeps them in-process (API tests);
     * `outbox` pushes them to a Redis list that Playwright reads (e2e). Never in production.
     * `none`: no gateway yet, every SMS fails (and is recorded as failed); production until a real
     * gateway is built. `demo-inbox`: the demo server only (JANTRIK_DEMO): nothing is sent; messages
     * to the seed's phones are kept 15 minutes for its public inbox page (docs/deploy-demo.md).
     */
    SMS_PROVIDER: z.enum(['console', 'memory', 'outbox', 'none', 'demo-inbox']).default('console'),
    /**
     * The public demo server (docs/deploy-demo.md): the "Demo" pages and locks, the demo inbox.
     * Needs a database whose name ends in `_demo` and SMS_PROVIDER `demo-inbox` or `none`.
     */
    JANTRIK_DEMO: z.stringbool().default(false),
    /**
     * Process the queues' jobs in this process (default). `false` for an API next to a separate
     * worker process (`worker-main.js`), which must keep it on.
     */
    QUEUE_WORKERS: z.stringbool().default(true),
    /**
     * Tests only: a fixed "today" (YYYY-MM-DD) for every calendar date the API works out (the
     * end-to-end suite sets it; `todayIn` in @jantrik/shared reads it). Timestamps stay real.
     * Refused in any other NODE_ENV.
     */
    JANTRIK_TEST_TODAY: isoDateSchema.optional(),
    /**
     * Tests only (self-serve step 6c, SS-6c.2): take the Terms as published, so an admin may open
     * sign-up while SIGNUP_TERMS_PUBLISHED is false (the Playwright suite sets it). Refused in any
     * other NODE_ENV: a real server opens sign-up only once the approved Terms are published.
     */
    JANTRIK_TEST_TERMS_PUBLISHED: z.stringbool().default(false),

    // Online admission (sprint 1 P3b, docs/admission.md → The public form).
    /**
     * Who checks the public form's Turnstile tokens: `cloudflare` (siteverify; development uses
     * Cloudflare's published always-pass test keys) or `fake` (API and Playwright tests only; it
     * never calls Cloudflare). Refused outside NODE_ENV=test.
     */
    TURNSTILE_PROVIDER: z.enum(['cloudflare', 'fake']).default('cloudflare'),
    /** The Turnstile secret key. Required in production, and never a published test secret. */
    TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
    /**
     * Admission codes per institute per day, whatever the phones and addresses (review focus 1):
     * both kinds together, the status page a fifth and the form the rest.
     */
    ADMISSION_OTP_PER_TENANT_PER_DAY: z.coerce.number().int().min(1).max(100_000).default(300),
    /** Seconds before a phone may get another admission code (the Playwright suite sets 1). */
    ADMISSION_OTP_PHONE_COOLDOWN_SEC: z.coerce.number().int().min(1).max(3600).default(60),
    /** The web app's public address (the status page link in the "received" SMS). */
    WEB_PUBLIC_URL: z.url().optional(),

    // Online fee payments through SSLCommerz, sandbox only (sprint 1 P7a, docs/payments.md).
    /**
     * Encrypts each institute's gateway credentials (AES-256-GCM, @jantrik/db payments/secrets).
     * Required in production; elsewhere one is derived from OTP_PEPPER when unset. Changing it
     * makes every saved store unreadable: each owner enters the credentials again.
     */
    PAYMENT_CREDENTIALS_KEY: z
      .string()
      .min(32, 'PAYMENT_CREDENTIALS_KEY must be at least 32 characters')
      .optional(),
    // Issued documents and their public verification (sprint 1 P9a, docs/documents.md).
    /**
     * Derives each issued document's verification code (HMAC, decision P9-S). Required in
     * production; elsewhere one is derived from OTP_PEPPER when unset. Changing it never breaks
     * verification (only the codes' hashes are stored); reprints of older documents are refused
     * and need a reissue. Back it up with the settings file.
     */
    DOCUMENT_CODE_KEY: z
      .string()
      .min(32, 'DOCUMENT_CODE_KEY must be at least 32 characters')
      .optional(),
    /** GET /public/verify/:code per address (IPv6 by /64), decision P9-Q. */
    DOCUMENT_VERIFY_PER_ADDRESS_PER_MIN: positiveInt(30),
    DOCUMENT_VERIFY_PER_ADDRESS_PER_HOUR: positiveInt(300),
    /** Not-found answers per address an hour; then 429 for the rest of the hour. */
    DOCUMENT_VERIFY_MISSES_PER_HOUR: positiveInt(50),
    // An institute's full data export (institute exit X1, docs/exit.md).
    /**
     * Encrypts the export files at rest (a key per export, derived from it) and signs the one-time
     * download links. Required in production; elsewhere one is derived from OTP_PEPPER when unset.
     * Changing it makes the exports already made unreadable (owners start a new one).
     */
    EXPORT_FILES_KEY: z
      .string()
      .min(32, 'EXPORT_FILES_KEY must be at least 32 characters')
      .optional(),
    /**
     * The folder of the export files, shared by the API and the worker (production: the export
     * volume, /var/lib/jantrik/exports). Default: jantrik-exports in the system's temporary folder.
     */
    EXPORT_DIR: z.string().trim().min(1).optional(),
    /**
     * The API's public address: the web app's origin followed by /api (plan C, C7), e.g.
     * https://app.<domain>/api; the base of the return and IPN addresses SSLCommerz is given.
     * Optional; an institute's account cannot be turned on without it. Normalised (lower-case
     * host, no default port, no trailing slash); any other path, a query or a fragment is refused
     * everywhere; production also refuses http, local hosts and any origin but WEB_PUBLIC_URL's
     * (production-env.ts).
     */
    API_PUBLIC_URL: z
      .string()
      .trim()
      .min(1)
      .optional()
      .transform((v) => (v === undefined ? undefined : (normaliseApiPublicUrl(v) ?? v))),
    /**
     * Development and tests only: a fake SSLCommerz on this machine (apps/api/test/support/
     * fake-sslcommerz.ts). Production refuses it and always calls SSLCommerz's sandbox.
     */
    SSLCOMMERZ_BASE_URL: z.string().trim().min(1).optional(),

    // Device receiver (ZKTeco attendance machines).
    /** Run the receiver inside the API process. Default: yes, except in production (own process). */
    INGEST_IN_PROCESS: z.stringbool().optional(),
    /**
     * Host and port a device is told to connect to; shown to admins in the device setup guide.
     * The host is required in production (never localhost there); elsewhere it defaults to
     * localhost.
     */
    INGEST_PUBLIC_HOST: z.string().trim().min(1).optional(),
    INGEST_PUBLIC_PORT: z.coerce.number().int().positive().optional(),
    ...ingestReceiverFields,

    // Rate limits. Per-phone / per-identifier limits are the real protection; per-IP limits are
    // generous because many Bangladeshi users share one IP (carrier CGNAT, school Wi-Fi).
    RATE_LIMIT_USER_PER_MIN: positiveInt(300),
    RATE_LIMIT_IP_PER_MIN: positiveInt(600),
    OTP_REQUEST_PER_IP_PER_HOUR: positiveInt(200),
    OTP_PER_PHONE_COOLDOWN_SEC: positiveInt(60),
    OTP_PER_PHONE_PER_15MIN: positiveInt(5),
    OTP_PER_PHONE_PER_DAY: positiveInt(10),
    LOGIN_PER_IP_PER_15MIN: positiveInt(300),
    LOGIN_PER_IDENTIFIER_PER_15MIN: positiveInt(5),
    // Staff invitations (POST /staff and re-invites) per institute and hour.
    STAFF_INVITES_PER_TENANT_PER_HOUR: positiveInt(30),
    // Stored images per institute, in MB (docs/files.md): over it, uploads get 413 STORAGE_FULL.
    FILE_STORAGE_PER_TENANT_MB: positiveInt(1024),
  })
  .superRefine((env, ctx) => {
    // Loosened settings must never leave a developer's machine.
    if (env.DEV_LAN && env.NODE_ENV !== 'development') {
      ctx.addIssue({
        code: 'custom',
        path: ['DEV_LAN'],
        message: 'DEV_LAN is for NODE_ENV=development only',
      });
    }
    if (env.JANTRIK_TEST_TERMS_PUBLISHED && env.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        path: ['JANTRIK_TEST_TERMS_PUBLISHED'],
        message: 'JANTRIK_TEST_TERMS_PUBLISHED is for NODE_ENV=test only',
      });
    }
    if (env.JANTRIK_TEST_TODAY && env.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        path: ['JANTRIK_TEST_TODAY'],
        message: 'JANTRIK_TEST_TODAY is for NODE_ENV=test only',
      });
    }
    // The demo server holds only the seeded institutes, and nothing real leaves it.
    if (env.SMS_PROVIDER === 'demo-inbox' && !env.JANTRIK_DEMO) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMS_PROVIDER'],
        message: 'SMS_PROVIDER=demo-inbox is for the demo server only (JANTRIK_DEMO=true)',
      });
    }
    if (env.JANTRIK_DEMO) {
      if (env.SMS_PROVIDER !== 'demo-inbox' && env.SMS_PROVIDER !== 'none') {
        ctx.addIssue({
          code: 'custom',
          path: ['SMS_PROVIDER'],
          message:
            'the demo server (JANTRIK_DEMO) sends nothing: SMS_PROVIDER must be demo-inbox or none',
        });
      }
      const urls = {
        DATABASE_URL: env.DATABASE_URL,
        DATABASE_PLATFORM_URL: env.DATABASE_PLATFORM_URL,
        DATABASE_LOGIN_URL: env.DATABASE_LOGIN_URL,
        DATABASE_INGEST_URL: env.DATABASE_INGEST_URL,
      };
      for (const [key, url] of Object.entries(urls)) {
        if (url !== undefined && !isDemoDatabaseUrl(url)) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `the demo server (JANTRIK_DEMO) runs only on a database whose name ends in _demo (${key})`,
          });
        }
      }
    }
    if (env.TURNSTILE_PROVIDER === 'fake' && env.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        path: ['TURNSTILE_PROVIDER'],
        message: 'TURNSTILE_PROVIDER=fake is for NODE_ENV=test only',
      });
    }
    if (env.NODE_ENV === 'production') {
      if (!env.TURNSTILE_SECRET_KEY || TURNSTILE_TEST_SECRETS.includes(env.TURNSTILE_SECRET_KEY)) {
        ctx.addIssue({
          code: 'custom',
          path: ['TURNSTILE_SECRET_KEY'],
          message:
            "TURNSTILE_SECRET_KEY is required in production and must not be one of Cloudflare's test secrets",
        });
      }
      if (!env.WEB_PUBLIC_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['WEB_PUBLIC_URL'],
          message: 'WEB_PUBLIC_URL is required in production (https://<the web app>)',
        });
      }
    }
    if (!env.PLATFORM_TOTP_KEY && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['PLATFORM_TOTP_KEY'],
        message: 'PLATFORM_TOTP_KEY is required in production',
      });
    }
    if (!env.DOCUMENT_CODE_KEY && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['DOCUMENT_CODE_KEY'],
        message: 'DOCUMENT_CODE_KEY is required in production (openssl rand -base64 48)',
      });
    }
    if (!env.PAYMENT_CREDENTIALS_KEY && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_CREDENTIALS_KEY'],
        message: 'PAYMENT_CREDENTIALS_KEY is required in production (openssl rand -base64 48)',
      });
    }
    if (env.NODE_ENV === 'production') {
      if (!env.EXPORT_FILES_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['EXPORT_FILES_KEY'],
          message: 'EXPORT_FILES_KEY is required in production (openssl rand -base64 48)',
        });
      }
      if (!env.EXPORT_DIR) {
        ctx.addIssue({
          code: 'custom',
          path: ['EXPORT_DIR'],
          message:
            'EXPORT_DIR is required in production: the export volume shared by the API and the worker (/var/lib/jantrik/exports)',
        });
      }
    }
    if (
      env.API_PUBLIC_URL !== undefined &&
      env.NODE_ENV !== 'production' &&
      normaliseApiPublicUrl(env.API_PUBLIC_URL) === null
    ) {
      // Production explains what is wrong with it (production-env.ts).
      ctx.addIssue({
        code: 'custom',
        path: ['API_PUBLIC_URL'],
        message:
          "API_PUBLIC_URL must be an origin followed by /api (e.g. http://localhost:3000/api): the web app's address, then /api only, with no query or fragment",
      });
    }
    if (env.SSLCOMMERZ_BASE_URL !== undefined) {
      // Only a fake SSLCommerz on this machine: payments are never sent anywhere else (P7a-S).
      const problem =
        env.NODE_ENV === 'production'
          ? "SSLCOMMERZ_BASE_URL is for development and tests only (a fake SSLCommerz); production always calls SSLCommerz's own address"
          : isLocalFakeUrl(env.SSLCOMMERZ_BASE_URL)
            ? null
            : 'SSLCOMMERZ_BASE_URL must be a fake SSLCommerz on this machine: http://127.0.0.1:<port> or http://localhost:<port>';
      if (problem) {
        ctx.addIssue({ code: 'custom', path: ['SSLCOMMERZ_BASE_URL'], message: problem });
      }
    }
    if (ingestInProcess(env) && !env.DATABASE_INGEST_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_INGEST_URL'],
        message:
          'DATABASE_INGEST_URL is required when the device receiver runs in the API process (INGEST_IN_PROCESS)',
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      (!env.INGEST_PUBLIC_HOST || UNDIALABLE_HOST.test(env.INGEST_PUBLIC_HOST))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['INGEST_PUBLIC_HOST'],
        message:
          'INGEST_PUBLIC_HOST is required in production: the address or domain name devices dial (not localhost or 0.0.0.0)',
      });
    }
    if (!env.COOKIE_SECURE && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true in production',
      });
    }
    // The other production rules (production-env.ts, docs/deploy.md → Environment checks).
    if (env.NODE_ENV === 'production') {
      for (const { path, message } of apiProductionProblems(env)) {
        ctx.addIssue({ code: 'custom', path: [path], message });
      }
    }
  })
  .transform((env) => ({
    ...env,
    INGEST_IN_PROCESS: ingestInProcess(env),
    INGEST_PUBLIC_HOST: env.INGEST_PUBLIC_HOST ?? 'localhost',
    INGEST_PUBLIC_PORT: env.INGEST_PUBLIC_PORT ?? env.INGEST_PORT,
  }));

export type Env = z.infer<typeof envSchema>;

/** A Postgres URL naming a database whose name ends in `_demo` (the demo server, JANTRIK_DEMO). */
export function isDemoDatabaseUrl(url: string): boolean {
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
    return /^[a-z0-9_]+_demo$/.test(name);
  } catch {
    return false;
  }
}

export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  // What the environment holds: the variables production must set, none of the database's
  // admin secrets (production-env.ts).
  const given = config['NODE_ENV'] === 'production' ? apiEnvironmentProblems(config) : [];
  if (!result.success || given.length > 0) {
    const errors = [
      ...(result.success ? [] : [z.prettifyError(result.error)]),
      ...(given.length > 0 ? [formatProblems(given)] : []),
    ];
    throw new Error(`Invalid environment variables:\n${errors.join('\n')}`);
  }
  return result.data;
}

/** Express `trust proxy` value from the TRUST_PROXY string. */
export function parseTrustProxy(value: string): boolean | number | string {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}
