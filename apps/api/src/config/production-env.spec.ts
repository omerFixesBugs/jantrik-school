import { readFileSync } from 'node:fs';
import path from 'node:path';
import { envSchema, validateEnv } from './env.js';
import { validateIngestEnv } from './ingest-env.js';
import {
  API_ONLY_SECRETS,
  DATABASE_ADMIN_SECRETS,
  normaliseOrigin,
  trustsAnyClient,
  unsafeOrigin,
} from './production-env.js';

// Every production rule (docs/deploy.md → Environment checks): refused in production, and the
// same settings still accepted where development and the tests use them.

/**
 * INGEST_TRUST_PROXY values a direct caller on port 4080 could get past (10b: the port stays open
 * beside Caddy): a hop count believes whoever connects, a range or a preset (uniquelocal holds
 * Docker's 172.16/12 gateways) the userland proxy's address, `true` everyone.
 */
const NOT_EXACT_ADDRESSES = [
  'true',
  'TRUE',
  'FALSE',
  '0',
  '1',
  '2',
  '0.0.0.0/0',
  '::/0',
  '172.16.0.0/12',
  '172.29.80.2/32',
  '172.29.80.0/29',
  'loopback',
  'linklocal',
  'uniquelocal',
  '172.29.80.2, uniquelocal',
  '172.29.80.2,1',
  '172.29.80.2,',
  '',
  ' ',
  '172.29.80',
  '172.29.80.256',
  'fe80::1%eth0',
  'caddy',
];
/** Exact addresses: Caddy's in the compose file, and one of another proxy after it. */
const EXACT_ADDRESSES = [
  'false',
  '172.29.80.2',
  '172.29.80.2,10.0.0.5',
  '172.29.80.2, 10.0.0.5',
  '::ffff:172.29.80.2',
  '2001:db8::5',
];

/** A complete production API (and worker) environment. */
const api = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://jantrik_app:pw@db:5432/jantrik',
  DATABASE_PLATFORM_URL: 'postgresql://jantrik_platform_app:pw@db:5432/jantrik',
  DATABASE_LOGIN_URL: 'postgresql://jantrik_login_app:pw@db:5432/jantrik',
  REDIS_URL: `redis://:${'f3'.repeat(24)}@redis:6379`,
  TRUST_PROXY: '1',
  PLATFORM_ORIGINS: 'https://platform.jantrik.com.bd',
  JWT_ACCESS_SECRET: 'q7Hk'.repeat(10),
  OTP_PEPPER: 'w3Zp'.repeat(10),
  PLATFORM_TOTP_KEY: 'e5Rt'.repeat(10),
  PAYMENT_CREDENTIALS_KEY: 'n8Wq'.repeat(10),
  DOCUMENT_CODE_KEY: 'v4Dk'.repeat(10),
  EXPORT_FILES_KEY: 'u6Yd'.repeat(10),
  EXPORT_DIR: '/var/lib/jantrik/exports',
  TURNSTILE_SECRET_KEY: '0x4AAAAAAAexampleRealSecretKeyXYZ',
  WEB_PUBLIC_URL: 'https://app.jantrik.com.bd',
  SMS_PROVIDER: 'none',
  INGEST_PUBLIC_HOST: 'devices.jantrik.com.bd',
};

/** A complete production receiver environment: its own variables only. */
const receiver = {
  NODE_ENV: 'production',
  DATABASE_INGEST_URL: 'postgresql://jantrik_ingest_app:pw@db:5432/jantrik',
  // Its own Redis user (deploy/redis/ingest-user.acl).
  REDIS_URL: `redis://jantrik_ingest:${'f3'.repeat(24)}@redis:6379`,
  QUEUE_PREFIX: 'jantrik',
};

/** validateEnv's error for `env`, or '' when it starts. */
const apiError = (env: Record<string, string | undefined>): string => {
  try {
    validateEnv(env);
    return '';
  } catch (error) {
    return (error as Error).message;
  }
};

const receiverError = (env: Record<string, string | undefined>): string => {
  try {
    validateIngestEnv(env);
    return '';
  } catch (error) {
    return (error as Error).message;
  }
};

/** The variables of an env file (KEY=value lines; commented-out ones too). */
const envFile = (name: string): Record<string, string> => {
  const text = readFileSync(path.resolve(import.meta.dirname, '../../../..', name), 'utf8');
  const vars: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^#?\s*([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m && m[2]) vars[m[1]!] = m[2];
  }
  return vars;
};

describe('production env: a complete production environment', () => {
  it('starts the API and the worker', () => {
    const env = validateEnv(api);
    expect(env.NODE_ENV).toBe('production');
    expect(env.INGEST_IN_PROCESS).toBe(false);
    expect(env.QUEUE_WORKERS).toBe(true);
    expect(validateEnv({ ...api, QUEUE_WORKERS: 'false' }).QUEUE_WORKERS).toBe(false);
  });

  it('starts the device receiver', () => {
    expect(receiverError(receiver)).toBe('');
  });
});

describe('production env: the API and the worker', () => {
  it('refuses the development and test SMS providers, the default included', () => {
    for (const SMS_PROVIDER of ['console', 'memory', 'outbox', undefined]) {
      expect(apiError({ ...api, SMS_PROVIDER })).toMatch(/SMS_PROVIDER/);
    }
    expect(apiError({ ...api, SMS_PROVIDER: 'none' })).toBe('');
  });

  it('refuses to start in demo mode (JANTRIK_DEMO) on the production configuration', () => {
    expect(validateEnv(api).JANTRIK_DEMO).toBe(false);
    for (const SMS_PROVIDER of ['none', 'demo-inbox']) {
      expect(apiError({ ...api, JANTRIK_DEMO: 'true', SMS_PROVIDER })).toMatch(
        /JANTRIK_DEMO\) runs only on a database whose name ends in _demo/,
      );
    }
    expect(apiError({ ...api, SMS_PROVIDER: 'demo-inbox' })).toMatch(/demo-inbox/);
    expect(envFile('deploy/.env.prod.example')['JANTRIK_DEMO']).toBeUndefined();
    // The demo server itself: the same production rules, on its own *_demo database.
    const demo = Object.fromEntries(
      ['DATABASE_URL', 'DATABASE_PLATFORM_URL', 'DATABASE_LOGIN_URL']
        .filter((key) => key in api)
        .map((key) => [key, api[key as keyof typeof api].replace(/\/jantrik$/, '/jantrik_demo')]),
    );
    expect(apiError({ ...api, ...demo, JANTRIK_DEMO: 'true', SMS_PROVIDER: 'demo-inbox' })).toBe(
      '',
    );
  });

  it('refuses a trust proxy that believes every client (true, or a /0 range)', () => {
    for (const value of ['true', 'TRUE', '0.0.0.0/0', '10.0.0.1, ::/0']) {
      expect(apiError({ ...api, TRUST_PROXY: value })).toMatch(/TRUST_PROXY must be false/);
    }
    for (const value of ['false', '1', '2', '10.0.0.2', '172.18.0.0/16', 'loopback']) {
      expect(apiError({ ...api, TRUST_PROXY: value })).toBe('');
    }
  });

  it("INGEST_TRUST_PROXY: false or exact addresses only, as the receiver's own rule", () => {
    for (const value of NOT_EXACT_ADDRESSES) {
      expect(apiError({ ...api, INGEST_TRUST_PROXY: value }), value).toMatch(
        /INGEST_TRUST_PROXY must be false or the exact addresses/,
      );
    }
    for (const value of EXACT_ADDRESSES) {
      expect(apiError({ ...api, INGEST_TRUST_PROXY: value }), value).toBe('');
    }
  });

  it('requires REDIS_URL and TRUST_PROXY to be set (their defaults suit a laptop only)', () => {
    for (const key of ['REDIS_URL', 'TRUST_PROXY']) {
      expect(apiError({ ...api, [key]: undefined })).toContain(`${key} must be set in production`);
      expect(apiError({ ...api, [key]: ' ' })).toContain(`${key} must be set in production`);
    }
  });

  it('refuses the device receiver inside the API process', () => {
    expect(apiError({ ...api, INGEST_IN_PROCESS: 'true' })).toMatch(/INGEST_IN_PROCESS/);
    expect(apiError({ ...api, INGEST_IN_PROCESS: 'false' })).toBe('');
  });

  it('allows https platform origins only, never local ones or a wildcard', () => {
    for (const origin of [
      'http://platform.jantrik.com.bd',
      'http://localhost:3000',
      'https://localhost:3000',
      'https://127.0.0.1',
      'https://[::1]:3000',
      'https://0.0.0.0',
      'https://web.localhost',
      '*',
      'platform.jantrik.com.bd',
    ]) {
      expect(
        apiError({ ...api, PLATFORM_ORIGINS: `https://platform.jantrik.com.bd,${origin}` }),
        origin,
      ).toMatch(/PLATFORM_ORIGINS(: ".*" is not an origin| must hold https origins only)/);
    }
    expect(unsafeOrigin('https://platform.jantrik.com.bd')).toBeNull();
  });

  it('has no CORS any more (plan C, C4): a CORS_ORIGINS left in an .env is ignored', () => {
    // Production starts without it, and with any value of it, the default included.
    expect(apiError(api)).toBe('');
    for (const value of ['*', 'http://localhost:3000', ' , ', 'https://evil.example']) {
      expect(apiError({ ...api, CORS_ORIGINS: value }), value).toBe('');
      expect(envSchema.parse({ ...api, CORS_ORIGINS: value })).not.toHaveProperty('CORS_ORIGINS');
    }
  });

  it('requires PLATFORM_ORIGINS in production: https and not local', () => {
    expect(apiError(api)).toBe('');
    expect(apiError({ ...api, PLATFORM_ORIGINS: undefined })).toMatch(
      /PLATFORM_ORIGINS must be set in production/,
    );
    expect(apiError({ ...api, PLATFORM_ORIGINS: ' , ' })).toMatch(/PLATFORM_ORIGINS must list/);
    expect(apiError({ ...api, PLATFORM_ORIGINS: 'http://platform.jantrik.com.bd' })).toMatch(
      /PLATFORM_ORIGINS must hold https origins only; "http:\/\/platform\.jantrik\.com\.bd" is not https/,
    );
    expect(apiError({ ...api, PLATFORM_ORIGINS: 'https://localhost:3000' })).toMatch(
      /a local address/,
    );
    // No CORS list to repeat it in any more (plan C, C4).
    expect(apiError({ ...api, PLATFORM_ORIGINS: 'https://admin.jantrik.com.bd' })).toBe('');
    expect(apiError({ ...api, PLATFORM_ORIGINS: 'not a url' })).toMatch(/PLATFORM_ORIGINS/);
  });

  it('normalises PLATFORM_ORIGINS (case, a trailing slash) and keeps the development default', () => {
    const dev = {
      DATABASE_URL: 'postgresql://jantrik_app:x@localhost:5432/jantrik',
      DATABASE_PLATFORM_URL: 'postgresql://jantrik_platform_app:x@localhost:5432/jantrik',
      DATABASE_LOGIN_URL: 'postgresql://jantrik_login_app:x@localhost:5432/jantrik',
      DATABASE_INGEST_URL: 'postgresql://jantrik_ingest_app:x@localhost:5432/jantrik',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
      OTP_PEPPER: 'y'.repeat(40),
    };
    expect(envSchema.parse(dev).PLATFORM_ORIGINS).toEqual(['http://localhost:3000']);
    expect(
      envSchema.parse({ ...dev, PLATFORM_ORIGINS: 'HTTPS://Platform.Jantrik.com.bd/' })
        .PLATFORM_ORIGINS,
    ).toEqual(['https://platform.jantrik.com.bd']);
    // A production list in another case or with a slash still starts.
    expect(apiError({ ...api, PLATFORM_ORIGINS: 'https://PLATFORM.jantrik.com.bd/' })).toBe('');
  });

  it('pins Redis to one exact version in the production compose, the development compose and CI', () => {
    const images = [
      'deploy/docker-compose.prod.yml',
      'docker-compose.yml',
      '.github/workflows/ci.yml',
    ].flatMap((file) =>
      [
        ...readFileSync(path.resolve(import.meta.dirname, '../../../..', file), 'utf8').matchAll(
          /image:\s*(redis:\S+)/g,
        ),
      ].map((m) => ({ file, image: m[1]! })),
    );
    // The production compose and the development one once each, CI's two jobs.
    expect(images).toHaveLength(4);
    for (const { file, image } of images) {
      expect(image, file).toMatch(/^redis:\d+\.\d+\.\d+-alpine$/);
    }
    expect(new Set(images.map((i) => i.image)).size).toBe(1);
  });

  it('treats an entry with a login, a path, a query or a fragment as no origin at all', () => {
    const dev = {
      DATABASE_URL: 'postgresql://jantrik_app:x@localhost:5432/jantrik',
      DATABASE_PLATFORM_URL: 'postgresql://jantrik_platform_app:x@localhost:5432/jantrik',
      // Required once PR #16 (P1-J) is merged; ignored by the schema before that.
      DATABASE_LOGIN_URL: 'postgresql://jantrik_login_app:x@localhost:5432/jantrik',
      DATABASE_INGEST_URL: 'postgresql://jantrik_ingest_app:x@localhost:5432/jantrik',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
      OTP_PEPPER: 'y'.repeat(40),
    };
    for (const entry of [
      // A URL's origin would drop the part before @: this is https://evil.example.
      'https://app.jantrik.com.bd@evil.example',
      'https://user:pw@app.jantrik.com.bd',
      'https://app.jantrik.com.bd/app',
      'https://app.jantrik.com.bd/?x=1',
      'https://app.jantrik.com.bd/#top',
    ]) {
      expect(normaliseOrigin(entry), entry).toBeNull();
      // Refused as a platform origin, in production and in development alike.
      expect(apiError({ ...api, PLATFORM_ORIGINS: entry })).toMatch(
        /PLATFORM_ORIGINS: ".*" is not an origin/,
      );
      expect(envSchema.safeParse({ ...dev, PLATFORM_ORIGINS: entry }).success).toBe(false);
    }
    expect(normaliseOrigin('HTTPS://App.Jantrik.com.bd:443/')).toBe('https://app.jantrik.com.bd');
  });

  it('refuses secrets shorter than 32 characters', () => {
    for (const key of ['JWT_ACCESS_SECRET', 'OTP_PEPPER', 'PLATFORM_TOTP_KEY']) {
      expect(apiError({ ...api, [key]: 'k'.repeat(31) })).toMatch(new RegExp(key));
    }
  });

  it('refuses the example and test secrets (the two env examples, CI, the test configs)', () => {
    const example = envFile('.env.example');
    const prodExample = envFile('deploy/.env.prod.example');
    const copied = [
      example['JWT_ACCESS_SECRET']!,
      example['OTP_PEPPER']!,
      prodExample['JWT_ACCESS_SECRET']!,
      prodExample['OTP_PEPPER']!,
      prodExample['PLATFORM_TOTP_KEY']!,
      'test-only-access-secret-0123456789abcdefghij',
      'ci-only-otp-pepper-0123456789abcdefghijklmno',
      'CHANGE_ME_generate_with_openssl_rand_base64_48',
      'placeholder-placeholder-placeholder-1234',
      'app_dev_password_0123456789abcdefghijklmn',
      'owner_ci_password_0123456789abcdefghijklm',
    ];
    for (const value of copied) expect(value).toMatch(/.{32}/);
    for (const key of ['JWT_ACCESS_SECRET', 'OTP_PEPPER', 'PLATFORM_TOTP_KEY']) {
      for (const value of copied) {
        expect(apiError({ ...api, [key]: value })).toContain(`${key} is an example value`);
      }
    }
  });

  it('refuses one secret used for two purposes', () => {
    expect(apiError({ ...api, OTP_PEPPER: api.JWT_ACCESS_SECRET })).toContain(
      'OTP_PEPPER must differ from JWT_ACCESS_SECRET',
    );
    expect(apiError({ ...api, PLATFORM_TOTP_KEY: api.OTP_PEPPER })).toContain(
      'PLATFORM_TOTP_KEY must differ from OTP_PEPPER',
    );
  });

  it('refuses the schema owner, the superuser and a URL without a login for the runtime logins', () => {
    for (const key of [
      'DATABASE_URL',
      'DATABASE_PLATFORM_URL',
      'DATABASE_LOGIN_URL',
      'DATABASE_INGEST_URL',
    ]) {
      for (const user of ['jantrik_owner', 'postgres']) {
        expect(apiError({ ...api, [key]: `postgresql://${user}:pw@db:5432/jantrik` })).toContain(
          `${key} must not log in as ${user} in production`,
        );
      }
      for (const url of ['postgresql://db:5432/jantrik', 'mysql://jantrik_app:pw@db/jantrik']) {
        expect(apiError({ ...api, [key]: url })).toContain(`${key} must be a postgresql:// URL`);
      }
    }
    // DATABASE_INGEST_URL is optional for the API (the receiver is its own process).
    expect(
      apiError({
        ...api,
        DATABASE_INGEST_URL: 'postgres://jantrik_ingest_app:pw@db/jantrik',
      }),
    ).toBe('');
  });

  it('refuses an example or short Redis password; a URL without one is allowed', () => {
    for (const password of ['CHANGE_ME_openssl_rand_hex_24', 'short', 'x'.repeat(23)]) {
      expect(apiError({ ...api, REDIS_URL: `redis://:${password}@redis:6379` })).toContain(
        'REDIS_URL holds an example password or one under 24 characters',
      );
    }
    expect(apiError({ ...api, REDIS_URL: `redis://:${'a1'.repeat(24)}@redis:6379` })).toBe('');
    expect(apiError({ ...api, REDIS_URL: 'redis://redis:6379' })).toBe('');
    // ioredis reads ?password= too.
    expect(apiError({ ...api, REDIS_URL: 'redis://redis:6379/0?password=short' })).toContain(
      'REDIS_URL holds an example password',
    );
    expect(apiError({ ...api, REDIS_URL: `redis://redis:6379?password=${'c4'.repeat(24)}` })).toBe(
      '',
    );
  });

  it("refuses the database's admin secrets in its environment (owner URL, superuser and role passwords)", () => {
    for (const key of DATABASE_ADMIN_SECRETS) {
      expect(apiError({ ...api, [key]: 'a1'.repeat(24) })).toContain(
        `${key} must not be given to the API or the worker in production`,
      );
    }
  });

  it('keeps the rules that were there: Secure cookie, no DEV_LAN, no test date, keys and host', () => {
    expect(apiError({ ...api, COOKIE_SECURE: 'false' })).toMatch(/COOKIE_SECURE/);
    expect(apiError({ ...api, DEV_LAN: 'true' })).toMatch(/DEV_LAN/);
    expect(apiError({ ...api, JANTRIK_TEST_TODAY: '2026-10-21' })).toMatch(/JANTRIK_TEST_TODAY/);
    expect(apiError({ ...api, PLATFORM_TOTP_KEY: undefined })).toMatch(/PLATFORM_TOTP_KEY/);
    for (const INGEST_PUBLIC_HOST of [undefined, 'localhost', '0.0.0.0']) {
      expect(apiError({ ...api, INGEST_PUBLIC_HOST })).toMatch(/INGEST_PUBLIC_HOST/);
    }
  });
});

describe('production env: document verification codes (sprint 1 P9a)', () => {
  it('requires DOCUMENT_CODE_KEY in production: at least 32 characters (P9-S)', () => {
    expect(apiError({ ...api, DOCUMENT_CODE_KEY: undefined })).toContain(
      'DOCUMENT_CODE_KEY is required in production',
    );
    expect(apiError({ ...api, DOCUMENT_CODE_KEY: 'k'.repeat(31) })).toMatch(
      /DOCUMENT_CODE_KEY must be at least 32 characters/,
    );
    expect(apiError({ ...api, DOCUMENT_CODE_KEY: 'k'.repeat(32) })).toBe('');
  });

  it('refuses an example key and one equal to another secret', () => {
    for (const value of [
      'CHANGE_ME_openssl_rand_base64_48',
      envFile('deploy/.env.prod.example')['DOCUMENT_CODE_KEY']!,
    ]) {
      expect(apiError({ ...api, DOCUMENT_CODE_KEY: value })).toContain(
        'DOCUMENT_CODE_KEY is an example value',
      );
    }
    for (const other of [
      'JWT_ACCESS_SECRET',
      'OTP_PEPPER',
      'PLATFORM_TOTP_KEY',
      'PAYMENT_CREDENTIALS_KEY',
    ] as const) {
      expect(apiError({ ...api, DOCUMENT_CODE_KEY: api[other] })).toContain(
        `DOCUMENT_CODE_KEY must differ from ${other}`,
      );
    }
  });

  it('requires WEB_PUBLIC_URL to be an https origin: it is printed on every QR (review of #56, 2)', () => {
    for (const url of [
      'http://app.jantrik.com.bd',
      'http://203.0.113.10:3000',
      'https://app.jantrik.com.bd/some/path?x=',
      'https://app.jantrik.com.bd/?x=1',
      'https://app.jantrik.com.bd/#v',
      'https://user:pw@app.jantrik.com.bd',
      'https://localhost:3000',
      'ftp://app.jantrik.com.bd',
    ]) {
      expect(apiError({ ...api, WEB_PUBLIC_URL: url }), url).toMatch(/WEB_PUBLIC_URL/);
    }
    expect(apiError({ ...api, WEB_PUBLIC_URL: 'https://app.jantrik.com.bd' })).toBe('');
    expect(apiError({ ...api, WEB_PUBLIC_URL: 'https://app.jantrik.com.bd/' })).toBe('');
  });

  it('never gives the key to the device receiver, and the production compose passes it to the API', () => {
    expect(API_ONLY_SECRETS).toContain('DOCUMENT_CODE_KEY');
    const compose = readFileSync(
      path.resolve(import.meta.dirname, '../../../../deploy/docker-compose.prod.yml'),
      'utf8',
    );
    expect(compose).toContain('DOCUMENT_CODE_KEY: ${DOCUMENT_CODE_KEY:?}');
  });

  it('development and tests need no key; the limits have their defaults', () => {
    const dev = {
      DATABASE_URL: 'postgresql://jantrik_app:x@localhost:5432/jantrik',
      DATABASE_PLATFORM_URL: 'postgresql://jantrik_platform_app:x@localhost:5432/jantrik',
      DATABASE_LOGIN_URL: 'postgresql://jantrik_login_app:x@localhost:5432/jantrik',
      DATABASE_INGEST_URL: 'postgresql://jantrik_ingest_app:x@localhost:5432/jantrik',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
      OTP_PEPPER: 'y'.repeat(40),
    };
    for (const NODE_ENV of ['development', 'test']) {
      expect(apiError({ ...dev, NODE_ENV })).toBe('');
      const env = envSchema.parse({ ...dev, NODE_ENV });
      expect(env.DOCUMENT_CODE_KEY).toBeUndefined();
      expect(env.DOCUMENT_VERIFY_PER_ADDRESS_PER_MIN).toBe(30);
      expect(env.DOCUMENT_VERIFY_PER_ADDRESS_PER_HOUR).toBe(300);
      expect(env.DOCUMENT_VERIFY_MISSES_PER_HOUR).toBe(50);
    }
  });
});

describe('production env: the institute export (institute exit X1)', () => {
  it('requires EXPORT_FILES_KEY (at least 32 characters) and EXPORT_DIR in production only', () => {
    expect(apiError({ ...api, EXPORT_FILES_KEY: undefined })).toContain(
      'EXPORT_FILES_KEY is required in production',
    );
    expect(apiError({ ...api, EXPORT_FILES_KEY: 'k'.repeat(31) })).toMatch(
      /EXPORT_FILES_KEY must be at least 32 characters/,
    );
    expect(apiError({ ...api, EXPORT_DIR: undefined })).toContain(
      'EXPORT_DIR is required in production',
    );
    expect(apiError({ ...api, EXPORT_FILES_KEY: 'k'.repeat(32) })).toBe('');
    const dev = {
      ...api,
      NODE_ENV: 'development',
      EXPORT_FILES_KEY: undefined,
      EXPORT_DIR: undefined,
    };
    expect(apiError(dev)).not.toMatch(/EXPORT_/);
  });

  it('refuses an example key and one equal to another secret', () => {
    for (const value of [
      'CHANGE_ME_openssl_rand_base64_48',
      envFile('deploy/.env.prod.example')['EXPORT_FILES_KEY']!,
    ]) {
      expect(apiError({ ...api, EXPORT_FILES_KEY: value })).toContain(
        'EXPORT_FILES_KEY is an example value',
      );
    }
    for (const other of [
      'JWT_ACCESS_SECRET',
      'OTP_PEPPER',
      'PLATFORM_TOTP_KEY',
      'PAYMENT_CREDENTIALS_KEY',
    ] as const) {
      expect(apiError({ ...api, EXPORT_FILES_KEY: api[other] })).toContain(
        `EXPORT_FILES_KEY must differ from ${other}`,
      );
    }
  });

  it('the device receiver must never be given it', () => {
    expect(receiverError({ ...receiver, EXPORT_FILES_KEY: 'u6Yd'.repeat(10) })).toContain(
      'EXPORT_FILES_KEY must not be given to the device receiver',
    );
  });
});

describe('production env: online payments (sprint 1 P7a)', () => {
  it('requires PAYMENT_CREDENTIALS_KEY in production: at least 32 characters', () => {
    expect(apiError({ ...api, PAYMENT_CREDENTIALS_KEY: undefined })).toContain(
      'PAYMENT_CREDENTIALS_KEY is required in production',
    );
    expect(apiError({ ...api, PAYMENT_CREDENTIALS_KEY: 'k'.repeat(31) })).toMatch(
      /PAYMENT_CREDENTIALS_KEY must be at least 32 characters/,
    );
    expect(apiError({ ...api, PAYMENT_CREDENTIALS_KEY: 'k'.repeat(32) })).toBe('');
  });

  it('refuses an example key and one equal to another secret', () => {
    for (const value of [
      'CHANGE_ME_openssl_rand_base64_48',
      envFile('deploy/.env.prod.example')['PAYMENT_CREDENTIALS_KEY']!,
    ]) {
      expect(apiError({ ...api, PAYMENT_CREDENTIALS_KEY: value })).toContain(
        'PAYMENT_CREDENTIALS_KEY is an example value',
      );
    }
    for (const other of ['JWT_ACCESS_SECRET', 'OTP_PEPPER', 'PLATFORM_TOTP_KEY'] as const) {
      expect(apiError({ ...api, PAYMENT_CREDENTIALS_KEY: api[other] })).toContain(
        `PAYMENT_CREDENTIALS_KEY must differ from ${other}`,
      );
    }
  });

  it('refuses the sandbox store variables and the base URL override in production', () => {
    for (const key of ['SSLCOMMERZ_SANDBOX_STORE_ID', 'SSLCOMMERZ_SANDBOX_STORE_PASSWORD']) {
      expect(apiError({ ...api, [key]: 'teststore0001' })).toContain(
        `${key} must not be set in production`,
      );
    }
    expect(apiError({ ...api, SSLCOMMERZ_BASE_URL: 'http://127.0.0.1:4090' })).toMatch(
      /SSLCOMMERZ_BASE_URL is for development and tests only/,
    );
  });

  it("allows API_PUBLIC_URL in production only as the web app's own https origin, then /api", () => {
    // Plan C, C7: the API is on the web app's origin under /api (SG-3), so the addresses
    // SSLCommerz is given name a host Caddy serves.
    expect(apiError({ ...api, API_PUBLIC_URL: 'https://app.jantrik.com.bd/api' })).toBe('');
    for (const url of [
      'http://app.jantrik.com.bd/api',
      'https://localhost:4000/api',
      'https://127.0.0.1/api',
      'https://user:pw@app.jantrik.com.bd/api',
      'not a url',
    ]) {
      expect(apiError({ ...api, API_PUBLIC_URL: url }), url).toMatch(
        /API_PUBLIC_URL must be the web app's own https address followed by \/api/,
      );
    }
    // Another path, none, a query or a fragment: refused in every environment (below too).
    for (const url of [
      'https://app.jantrik.com.bd',
      'https://app.jantrik.com.bd/',
      'https://app.jantrik.com.bd/API',
      'https://app.jantrik.com.bd/api/v1',
      'https://app.jantrik.com.bd/apis',
      'https://app.jantrik.com.bd//api',
      'https://app.jantrik.com.bd/api?x=1',
      'https://app.jantrik.com.bd/api#top',
    ]) {
      expect(apiError({ ...api, API_PUBLIC_URL: url }), url).toMatch(/API_PUBLIC_URL/);
    }
    // Another host than WEB_PUBLIC_URL's (the API's host of old included): Caddy serves no such
    // site, so SSLCommerz's notifications would be lost.
    for (const url of [
      'https://api.jantrik.com.bd/api',
      'https://platform.jantrik.com.bd/api',
      'https://app.jantrik.com.bd:8443/api',
    ]) {
      expect(apiError({ ...api, API_PUBLIC_URL: url }), url).toMatch(
        /API_PUBLIC_URL must be WEB_PUBLIC_URL's origin followed by \/api \(https:\/\/app\.jantrik\.com\.bd\/api\)/,
      );
    }
    // Optional: turning an institute's account on needs it (the account API answers 422).
    expect(apiError({ ...api, API_PUBLIC_URL: undefined })).toBe('');
    // Normalised (a trailing slash, the host's case): the base of the return and IPN addresses.
    for (const url of ['https://APP.jantrik.com.bd/api/', 'https://app.jantrik.com.bd:443/api']) {
      expect(envSchema.parse({ ...api, API_PUBLIC_URL: url }).API_PUBLIC_URL, url).toBe(
        'https://app.jantrik.com.bd/api',
      );
      expect(apiError({ ...api, API_PUBLIC_URL: url }), url).toBe('');
    }
    // WEB_PUBLIC_URL written in another case or with a slash still matches.
    expect(
      apiError({
        ...api,
        WEB_PUBLIC_URL: 'https://App.Jantrik.com.bd/',
        API_PUBLIC_URL: 'https://app.jantrik.com.bd/api',
      }),
    ).toBe('');
  });

  it('API_PUBLIC_URL outside production: an origin then /api, nothing else', () => {
    const dev = {
      DATABASE_URL: 'postgresql://jantrik_app:x@localhost:5432/jantrik',
      DATABASE_PLATFORM_URL: 'postgresql://jantrik_platform_app:x@localhost:5432/jantrik',
      DATABASE_LOGIN_URL: 'postgresql://jantrik_login_app:x@localhost:5432/jantrik',
      DATABASE_INGEST_URL: 'postgresql://jantrik_ingest_app:x@localhost:5432/jantrik',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
      OTP_PEPPER: 'y'.repeat(40),
    };
    for (const NODE_ENV of ['development', 'test']) {
      // The web app's port through its rewrite, or a tunnel to it (docs/payments.md).
      for (const url of [
        'http://localhost:3000/api',
        'http://LOCALHOST:3000/api/',
        'https://abc.trycloudflare.com/api',
      ]) {
        expect(apiError({ ...dev, NODE_ENV, API_PUBLIC_URL: url }), url).toBe('');
      }
      expect(
        envSchema.parse({ ...dev, NODE_ENV, API_PUBLIC_URL: 'http://LOCALHOST:3000/api/' })
          .API_PUBLIC_URL,
      ).toBe('http://localhost:3000/api');
      for (const url of [
        // The API's own port of old: the IPN would miss the /api the rewrite expects.
        'http://localhost:4000',
        'http://localhost:3000/',
        'http://localhost:3000/API',
        'http://localhost:3000/api/public',
        'http://localhost:3000/api?x=1',
        'http://localhost:3000/api#x',
        'http://user@localhost:3000/api',
        'localhost:3000/api',
      ]) {
        expect(apiError({ ...dev, NODE_ENV, API_PUBLIC_URL: url }), url).toMatch(
          /API_PUBLIC_URL must be an origin followed by \/api \(e\.g\. http:\/\/localhost:3000\/api\)/,
        );
      }
    }
  });

  it('never gives the key to the device receiver', () => {
    expect(API_ONLY_SECRETS).toContain('PAYMENT_CREDENTIALS_KEY');
    expect(receiverError({ ...receiver, PAYMENT_CREDENTIALS_KEY: 'n8Wq'.repeat(10) })).toContain(
      'PAYMENT_CREDENTIALS_KEY must not be given to the device receiver in production',
    );
  });

  it('development and tests need no key; the override only names a fake on this machine', () => {
    const dev = {
      DATABASE_URL: 'postgresql://jantrik_app:x@localhost:5432/jantrik',
      DATABASE_PLATFORM_URL: 'postgresql://jantrik_platform_app:x@localhost:5432/jantrik',
      DATABASE_LOGIN_URL: 'postgresql://jantrik_login_app:x@localhost:5432/jantrik',
      DATABASE_INGEST_URL: 'postgresql://jantrik_ingest_app:x@localhost:5432/jantrik',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
      OTP_PEPPER: 'y'.repeat(40),
    };
    for (const NODE_ENV of ['development', 'test']) {
      expect(apiError({ ...dev, NODE_ENV })).toBe('');
      expect(envSchema.parse({ ...dev, NODE_ENV }).PAYMENT_CREDENTIALS_KEY).toBeUndefined();
      for (const url of ['http://127.0.0.1:4090', 'http://localhost:51234']) {
        expect(apiError({ ...dev, NODE_ENV, SSLCOMMERZ_BASE_URL: url }), url).toBe('');
      }
      for (const url of ['https://sandbox.sslcommerz.com', 'http://10.0.0.5:4090', 'nope']) {
        expect(apiError({ ...dev, NODE_ENV, SSLCOMMERZ_BASE_URL: url }), url).toMatch(
          /SSLCOMMERZ_BASE_URL/,
        );
      }
      // The owner's own sandbox store, for the two owner commands.
      expect(apiError({ ...dev, NODE_ENV, SSLCOMMERZ_SANDBOX_STORE_ID: 'teststore0001' })).toBe('');
      expect(apiError({ ...dev, NODE_ENV, API_PUBLIC_URL: 'http://localhost:3000/api' })).toBe('');
    }
  });
});

describe('production env: the device receiver', () => {
  it('trusts false or exact addresses only: never a hop count, a range, a preset or true', () => {
    for (const value of NOT_EXACT_ADDRESSES) {
      expect(receiverError({ ...receiver, INGEST_TRUST_PROXY: value }), value).toMatch(
        /INGEST_TRUST_PROXY must be false or the exact addresses/,
      );
    }
    for (const value of EXACT_ADDRESSES) {
      expect(receiverError({ ...receiver, INGEST_TRUST_PROXY: value }), value).toBe('');
    }
  });

  it('logs in as its own role only', () => {
    for (const user of ['jantrik_owner', 'postgres', 'jantrik_app', 'jantrik_platform_app']) {
      expect(
        receiverError({
          ...receiver,
          DATABASE_INGEST_URL: `postgresql://${user}:pw@db:5432/jantrik`,
        }),
      ).toContain(`DATABASE_INGEST_URL must not log in as ${user} in production`);
    }
  });

  it('requires REDIS_URL', () => {
    expect(receiverError({ ...receiver, REDIS_URL: undefined })).toContain(
      'REDIS_URL must be set in production',
    );
  });

  it("refuses to start when it is given any of the API's logins or secrets", () => {
    for (const key of API_ONLY_SECRETS) {
      expect(receiverError({ ...receiver, [key]: 'anything' })).toContain(
        `${key} must not be given to the device receiver in production`,
      );
    }
    // An empty value is not a secret given.
    expect(receiverError({ ...receiver, DATABASE_URL: '' })).toBe('');
  });

  it("refuses the database's admin secrets too", () => {
    for (const key of DATABASE_ADMIN_SECRETS) {
      expect(receiverError({ ...receiver, [key]: 'a1'.repeat(24) })).toContain(
        `${key} must not be given to the device receiver in production`,
      );
    }
  });

  it('refuses an example or short Redis password', () => {
    expect(
      receiverError({
        ...receiver,
        REDIS_URL: 'redis://jantrik_ingest:CHANGE_ME_openssl_rand_hex_24@redis:6379',
      }),
    ).toContain('REDIS_URL holds an example password');
    expect(
      receiverError({ ...receiver, REDIS_URL: `redis://jantrik_ingest:${'b2'.repeat(24)}@redis` }),
    ).toBe('');
  });

  it("the receiver's REDIS_URL must log in as jantrik_ingest, its own Redis user", () => {
    const pw = 'f3'.repeat(24);
    for (const url of [`redis://:${pw}@redis:6379`, `redis://default:${pw}@redis:6379`]) {
      expect(receiverError({ ...receiver, REDIS_URL: url })).toMatch(
        /REDIS_URL must log in as jantrik_ingest/,
      );
    }
    expect(
      receiverError({ ...receiver, REDIS_URL: `redis://jantrik_ingest:${pw}@redis:6379` }),
    ).toBe('');
  });
});

describe('production env: development and tests are not affected', () => {
  it('accepts the API as Playwright starts it (NODE_ENV=test, outbox SMS, http://localhost)', () => {
    // apps/web/playwright.config.ts → webServer (the API).
    const e2e = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://jantrik_app:app_ci_password@localhost:5432/jantrik_e2e',
      DATABASE_PLATFORM_URL: 'postgresql://jantrik_platform_app:p@localhost:5432/jantrik_e2e',
      DATABASE_LOGIN_URL: 'postgresql://jantrik_login_app:l@localhost:5432/jantrik_e2e',
      DATABASE_INGEST_URL: 'postgresql://jantrik_ingest_app:i@localhost:5432/jantrik_e2e',
      INGEST_IN_PROCESS: 'true',
      INGEST_TRUST_PROXY: 'true',
      REDIS_URL: 'redis://localhost:6379/2',
      SMS_PROVIDER: 'outbox',
      JANTRIK_TEST_TODAY: '2026-10-21',
      JWT_ACCESS_SECRET: 'ci-only-access-secret-0123456789abcdefghijkl',
      OTP_PEPPER: 'ci-only-otp-pepper-0123456789abcdefghijklmno',
      // The fake SSLCommerz and the API's own address (online payments).
      SSLCOMMERZ_BASE_URL: 'http://127.0.0.1:4090',
      API_PUBLIC_URL: 'http://localhost:3000/api',
    };
    expect(apiError(e2e)).toBe('');
    // The API tests (apps/api/vitest.config.ts): TRUST_PROXY=true, memory SMS.
    expect(apiError({ ...e2e, TRUST_PROXY: 'true', SMS_PROVIDER: 'memory' })).toBe('');
  });

  it('accepts the development defaults', () => {
    const dev = {
      DATABASE_URL: 'postgresql://jantrik_app:app_dev_password@localhost:5432/jantrik',
      DATABASE_PLATFORM_URL: 'postgresql://jantrik_platform_app:p@localhost:5432/jantrik',
      DATABASE_LOGIN_URL: 'postgresql://jantrik_login_app:l@localhost:5432/jantrik',
      DATABASE_INGEST_URL: 'postgresql://jantrik_ingest_app:i@localhost:5432/jantrik',
      ...Object.fromEntries(
        Object.entries(envFile('.env.example')).filter(([k]) =>
          ['JWT_ACCESS_SECRET', 'OTP_PEPPER', 'SMS_PROVIDER'].includes(k),
        ),
      ),
    };
    expect(apiError(dev)).toBe('');
    expect(envSchema.parse(dev).NODE_ENV).toBe('development');
  });

  it('accepts the receiver inside the development API, given every API variable', () => {
    expect(
      receiverError({
        ...receiver,
        NODE_ENV: 'development',
        REDIS_URL: undefined,
        INGEST_TRUST_PROXY: 'true',
        DATABASE_URL: 'postgresql://jantrik_app:x@localhost/jantrik',
        JWT_ACCESS_SECRET: 'x'.repeat(40),
      }),
    ).toBe('');
  });

  it('trustsAnyClient reads lists and cases', () => {
    expect(trustsAnyClient('loopback, 10.0.0.0/8')).toBe(false);
    expect(trustsAnyClient('loopback, True')).toBe(true);
  });
});
