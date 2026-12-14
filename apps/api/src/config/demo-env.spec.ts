import { envSchema, isDemoDatabaseUrl } from './env.js';

const urls = (db: string) => ({
  DATABASE_URL: `postgresql://x@postgres/${db}`,
  DATABASE_PLATFORM_URL: `postgresql://p@postgres/${db}`,
  DATABASE_LOGIN_URL: `postgresql://l@postgres/${db}`,
  DATABASE_INGEST_URL: `postgresql://i@postgres/${db}`,
});
const secrets = { JWT_ACCESS_SECRET: 'x'.repeat(40), OTP_PEPPER: 'y'.repeat(40) };

describe('env: the demo server (JANTRIK_DEMO)', () => {
  it('runs only on a database named *_demo, with every login', () => {
    const ok = envSchema.safeParse({
      ...urls('jantrik_demo'),
      ...secrets,
      JANTRIK_DEMO: 'true',
      SMS_PROVIDER: 'demo-inbox',
    });
    expect(ok.success).toBe(true);

    const prod = envSchema.safeParse({
      ...urls('jantrik'),
      ...secrets,
      JANTRIK_DEMO: 'true',
      SMS_PROVIDER: 'demo-inbox',
    });
    expect(prod.success).toBe(false);
    for (const key of ['DATABASE_URL', 'DATABASE_PLATFORM_URL', 'DATABASE_LOGIN_URL']) {
      expect(JSON.stringify(prod.error), key).toContain(key);
    }

    const oneWrong = envSchema.safeParse({
      ...urls('jantrik_demo'),
      DATABASE_LOGIN_URL: 'postgresql://l@postgres/jantrik',
      ...secrets,
      JANTRIK_DEMO: 'true',
      SMS_PROVIDER: 'none',
    });
    expect(oneWrong.success).toBe(false);
    expect(JSON.stringify(oneWrong.error)).toContain('DATABASE_LOGIN_URL');
  });

  it('sends nothing: only demo-inbox or none', () => {
    for (const SMS_PROVIDER of ['console', 'outbox', 'memory']) {
      const r = envSchema.safeParse({
        ...urls('jantrik_demo'),
        ...secrets,
        JANTRIK_DEMO: 'true',
        SMS_PROVIDER,
      });
      expect(r.success, SMS_PROVIDER).toBe(false);
    }
  });

  it('the demo inbox is refused anywhere else', () => {
    const r = envSchema.safeParse({ ...urls('jantrik'), ...secrets, SMS_PROVIDER: 'demo-inbox' });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error)).toContain('demo-inbox');
  });

  it('is off by default', () => {
    const r = envSchema.safeParse({ ...urls('jantrik'), ...secrets });
    expect(r.success && r.data.JANTRIK_DEMO).toBe(false);
  });

  it('reads the database name from the URL', () => {
    expect(isDemoDatabaseUrl('postgresql://a:b@postgres:5432/jantrik_demo')).toBe(true);
    expect(isDemoDatabaseUrl('postgresql://a:b@postgres:5432/jantrik_demo?sslmode=require')).toBe(
      true,
    );
    expect(isDemoDatabaseUrl('postgresql://a:b@postgres:5432/jantrik')).toBe(false);
    expect(isDemoDatabaseUrl('postgresql://a:b@postgres:5432/jantrik_demo_old')).toBe(false);
    expect(isDemoDatabaseUrl('postgresql://a:b@postgres:5432/')).toBe(false);
    expect(isDemoDatabaseUrl('not a url')).toBe(false);
  });
});
