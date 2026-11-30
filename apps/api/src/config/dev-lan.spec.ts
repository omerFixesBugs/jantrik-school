import { isAllowedOrigin, isPrivateLanOrigin, refreshCookieSecure } from './dev-lan.js';
import { envSchema } from './env.js';

const base = {
  DATABASE_URL: 'postgresql://x@localhost/jantrik',
  DATABASE_PLATFORM_URL: 'postgresql://p@localhost/jantrik',
  DATABASE_LOGIN_URL: 'postgresql://l@localhost/jantrik',
  DATABASE_INGEST_URL: 'postgresql://i@localhost/jantrik',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
  OTP_PEPPER: 'y'.repeat(40),
};

/** What every production environment also needs (production-env.spec.ts tests these rules). */
const prodRest = {
  SMS_PROVIDER: 'none',
  CORS_ORIGINS: 'https://app.example.com,https://platform.example.com',
  PLATFORM_ORIGINS: 'https://platform.example.com',
  TURNSTILE_SECRET_KEY: '0x4AAAAAAAexampleRealSecretKeyXYZ',
  WEB_PUBLIC_URL: 'https://app.example.com',
  PAYMENT_CREDENTIALS_KEY: 'p'.repeat(40),
  DOCUMENT_CODE_KEY: 'd'.repeat(40),
  EXPORT_FILES_KEY: 'e'.repeat(40),
  EXPORT_DIR: '/var/lib/jantrik/exports',
};

describe('env: loosened settings never leave development', () => {
  it('DEV_LAN is accepted only in development', () => {
    expect(envSchema.safeParse({ ...base, NODE_ENV: 'development', DEV_LAN: 'true' }).success).toBe(
      true,
    );
    for (const NODE_ENV of ['test', 'production']) {
      const result = envSchema.safeParse({ ...base, NODE_ENV, DEV_LAN: 'true' });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).toContain('DEV_LAN');
    }
  });

  it('a fixed test date (JANTRIK_TEST_TODAY) is accepted only in tests, and only a real date', () => {
    expect(
      envSchema.safeParse({ ...base, NODE_ENV: 'test', JANTRIK_TEST_TODAY: '2026-10-21' }).success,
    ).toBe(true);
    for (const NODE_ENV of ['development', 'production']) {
      const result = envSchema.safeParse({
        ...base,
        NODE_ENV,
        PLATFORM_TOTP_KEY: 'k'.repeat(32),
        JANTRIK_TEST_TODAY: '2026-10-21',
      });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).toContain('JANTRIK_TEST_TODAY');
    }
    const bad = envSchema.safeParse({
      ...base,
      NODE_ENV: 'test',
      JANTRIK_TEST_TODAY: '2026-02-30',
    });
    expect(bad.success).toBe(false);
  });

  it('COOKIE_SECURE=false is refused in production', () => {
    const prod = {
      ...base,
      ...prodRest,
      NODE_ENV: 'production',
      PLATFORM_TOTP_KEY: 'k'.repeat(32),
      INGEST_PUBLIC_HOST: 'devices.example.com',
    };
    const result = envSchema.safeParse({ ...prod, COOKIE_SECURE: 'false' });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error)).toContain('COOKIE_SECURE');
    expect(envSchema.safeParse(prod).success).toBe(true);
  });

  it('PLATFORM_TOTP_KEY is required in production only', () => {
    const result = envSchema.safeParse({ ...base, NODE_ENV: 'production' });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error)).toContain('PLATFORM_TOTP_KEY');
    expect(envSchema.safeParse({ ...base, NODE_ENV: 'development' }).success).toBe(true);
    const short = envSchema.safeParse({ ...base, NODE_ENV: 'production', PLATFORM_TOTP_KEY: 'x' });
    expect(short.success).toBe(false);
  });

  it('the fake Turnstile is for tests only; production needs a real secret and the web address', () => {
    for (const NODE_ENV of ['development', 'production']) {
      const result = envSchema.safeParse({
        ...base,
        ...prodRest,
        NODE_ENV,
        PLATFORM_TOTP_KEY: 'k'.repeat(32),
        INGEST_PUBLIC_HOST: 'devices.example.com',
        TURNSTILE_PROVIDER: 'fake',
      });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).toContain('TURNSTILE_PROVIDER');
    }
    expect(
      envSchema.safeParse({ ...base, NODE_ENV: 'test', TURNSTILE_PROVIDER: 'fake' }).success,
    ).toBe(true);
    const prod = {
      ...base,
      ...prodRest,
      NODE_ENV: 'production',
      PLATFORM_TOTP_KEY: 'k'.repeat(32),
      INGEST_PUBLIC_HOST: 'devices.example.com',
    };
    for (const secret of [undefined, '1x0000000000000000000000000000000AA']) {
      const result = envSchema.safeParse({ ...prod, TURNSTILE_SECRET_KEY: secret });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).toContain('TURNSTILE_SECRET_KEY');
    }
    const noWeb = envSchema.safeParse({ ...prod, WEB_PUBLIC_URL: undefined });
    expect(JSON.stringify(noWeb.error)).toContain('WEB_PUBLIC_URL');
    // Development may use Cloudflare's test keys.
    expect(
      envSchema.safeParse({
        ...base,
        NODE_ENV: 'development',
        TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      }).success,
    ).toBe(true);
  });

  it('DEV_LAN is off by default', () => {
    expect(envSchema.parse({ ...base, NODE_ENV: 'development' }).DEV_LAN).toBe(false);
  });
});

describe('LAN origins', () => {
  it.each([
    ['http://192.168.0.200:3000', true],
    ['http://10.0.0.5:3000', true],
    ['http://172.16.4.2:3000', true],
    ['http://172.31.255.1:3000', true],
    ['http://172.32.0.1:3000', false], // outside 172.16.0.0/12
    ['http://192.168.0.200:4000', false], // only the web dev port
    ['https://192.168.0.200:3000', false],
    ['http://8.8.8.8:3000', false],
    ['http://evil.example.com:3000', false],
    ['http://192.168.0.200.evil.com:3000', false],
    ['not a url', false],
  ])('%s → %s', (origin, ok) => {
    expect(isPrivateLanOrigin(origin)).toBe(ok);
  });
});

describe('CORS', () => {
  const env = (NODE_ENV: 'development' | 'test' | 'production', DEV_LAN: boolean) => ({
    NODE_ENV,
    DEV_LAN,
    CORS_ORIGINS: ['http://localhost:3000'],
  });

  it('the allowlist always works', () => {
    expect(isAllowedOrigin('http://localhost:3000', env('production', false))).toBe(true);
    expect(isAllowedOrigin('http://localhost:3000', env('development', true))).toBe(true);
  });

  it('a LAN origin only in development with DEV_LAN', () => {
    expect(isAllowedOrigin('http://192.168.0.200:3000', env('development', true))).toBe(true);
    expect(isAllowedOrigin('http://192.168.0.200:3000', env('development', false))).toBe(false);
    // Validation refuses DEV_LAN outside development; even if it got through, it does nothing.
    expect(isAllowedOrigin('http://192.168.0.200:3000', env('production', true))).toBe(false);
    expect(isAllowedOrigin('http://192.168.0.200:3000', env('test', true))).toBe(false);
  });

  it('public origins never', () => {
    expect(isAllowedOrigin('https://evil.example.com', env('development', true))).toBe(false);
  });
});

describe('refresh cookie Secure flag', () => {
  it('off only in development with DEV_LAN', () => {
    expect(
      refreshCookieSecure({ NODE_ENV: 'development', DEV_LAN: true, COOKIE_SECURE: true }),
    ).toBe(false);
    expect(
      refreshCookieSecure({ NODE_ENV: 'development', DEV_LAN: false, COOKIE_SECURE: true }),
    ).toBe(true);
    expect(
      refreshCookieSecure({ NODE_ENV: 'production', DEV_LAN: true, COOKIE_SECURE: true }),
    ).toBe(true);
  });
});

describe('env: device receiver', () => {
  const { DATABASE_INGEST_URL: _omit, ...withoutIngest } = base;

  it('runs in process by default outside production, and then needs its database login', () => {
    const parsed = envSchema.parse({ ...base, NODE_ENV: 'development' });
    expect(parsed.INGEST_IN_PROCESS).toBe(true);
    const result = envSchema.safeParse({ ...withoutIngest, NODE_ENV: 'development' });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('DATABASE_INGEST_URL');
  });

  it('is its own process in production unless told otherwise', () => {
    const prod = {
      ...withoutIngest,
      ...prodRest,
      NODE_ENV: 'production',
      PLATFORM_TOTP_KEY: 'k'.repeat(40),
      INGEST_PUBLIC_HOST: '203.0.113.7',
    };
    expect(envSchema.parse(prod).INGEST_IN_PROCESS).toBe(false);
    expect(envSchema.safeParse({ ...prod, INGEST_IN_PROCESS: 'true' }).success).toBe(false);
  });

  it('the public host (the setup guide) must be set in production, to an address devices can dial', () => {
    const prod = {
      ...base,
      ...prodRest,
      NODE_ENV: 'production',
      PLATFORM_TOTP_KEY: 'k'.repeat(40),
    };
    const undialable = [
      'localhost',
      'LOCALHOST',
      '127.0.0.1',
      '::1',
      '[::1]',
      '0.0.0.0',
      '::',
      '[::]',
    ];
    for (const host of [undefined, ...undialable]) {
      const result = envSchema.safeParse({ ...prod, INGEST_PUBLIC_HOST: host });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['INGEST_PUBLIC_HOST']);
    }
    for (const host of ['devices.example.com', '203.0.113.7']) {
      expect(envSchema.parse({ ...prod, INGEST_PUBLIC_HOST: host }).INGEST_PUBLIC_HOST).toBe(host);
    }
    // Elsewhere localhost unless set.
    for (const NODE_ENV of ['development', 'test']) {
      expect(envSchema.parse({ ...base, NODE_ENV }).INGEST_PUBLIC_HOST).toBe('localhost');
    }
  });

  it('takes the public port from the listen port unless set, and has the documented limits', () => {
    const env = envSchema.parse({ ...base, INGEST_PORT: '4280' });
    expect(env.INGEST_PUBLIC_PORT).toBe(4280);
    expect(envSchema.parse({ ...base, INGEST_PUBLIC_PORT: '443' }).INGEST_PUBLIC_PORT).toBe(443);
    expect(envSchema.parse(base)).toMatchObject({
      INGEST_PORT: 4080,
      INGEST_PUBLIC_HOST: 'localhost',
      INGEST_TRUST_PROXY: 'false',
      INGEST_PER_IP_PER_MIN: 1200,
      INGEST_PER_DEVICE_PER_MIN: 300,
      INGEST_PER_DEVICE_ALL_PER_MIN: 1200,
      INGEST_REFUSED_PER_IP_PER_10MIN: 30,
      INGEST_MAX_ATTLOG_BYTES: 524288,
      INGEST_MAX_DRAIN_BYTES: 2097152,
    });
  });
});
