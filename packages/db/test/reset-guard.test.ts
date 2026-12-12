import { describe, expect, it } from 'vitest';
import {
  assertDemoSeedTarget,
  assertLocalDevDatabase,
  maySeedPlatformAdmin,
} from '../src/seed/reset-guard.js';

const url = (user: string, host: string, db: string, port = 5432) =>
  `postgresql://${user}:secret@${host}:${port}/${db}`;

const env = (overrides: Record<string, string | undefined> = {}) => ({
  DATABASE_MIGRATION_URL: url('jantrik_owner', 'localhost', 'jantrik'),
  DATABASE_URL: url('jantrik_app', 'localhost', 'jantrik'),
  ...overrides,
});

describe('db:reset guard', () => {
  it('allows the local dev database', () => {
    expect(assertLocalDevDatabase(env())).toEqual({
      host: 'localhost',
      port: '5432',
      database: 'jantrik',
    });
    for (const host of ['127.0.0.1', '[::1]']) {
      expect(() =>
        assertLocalDevDatabase(
          env({
            DATABASE_MIGRATION_URL: url('o', host, 'jantrik'),
            DATABASE_URL: url('a', host, 'jantrik'),
          }),
        ),
      ).not.toThrow();
    }
  });

  it('refuses in production, whatever the URL', () => {
    expect(() => assertLocalDevDatabase(env({ NODE_ENV: 'production' }))).toThrow(/production/);
  });

  it.each(['jantrik_test', 'jantrik_e2e', 'jantrik_prod', 'postgres'])(
    'refuses database %s',
    (db) => {
      expect(() =>
        assertLocalDevDatabase(
          env({
            DATABASE_MIGRATION_URL: url('o', 'localhost', db),
            DATABASE_URL: url('a', 'localhost', db),
          }),
        ),
      ).toThrow(/not the local dev database/);
    },
  );

  it.each(['db.example.com', '10.0.0.5', 'jantrik.internal'])('refuses remote host %s', (host) => {
    expect(() =>
      assertLocalDevDatabase(
        env({
          DATABASE_MIGRATION_URL: url('o', host, 'jantrik'),
          DATABASE_URL: url('a', host, 'jantrik'),
        }),
      ),
    ).toThrow(/not this machine/);
  });

  it('refuses when the two URLs point at different databases', () => {
    expect(() =>
      assertLocalDevDatabase(env({ DATABASE_URL: url('a', 'db.example.com', 'jantrik') })),
    ).toThrow(/different databases/);
    expect(() =>
      assertLocalDevDatabase(env({ DATABASE_URL: url('a', 'localhost', 'jantrik', 5433) })),
    ).toThrow(/different databases/);
  });

  it('refuses missing or malformed URLs', () => {
    expect(() => assertLocalDevDatabase(env({ DATABASE_MIGRATION_URL: undefined }))).toThrow(
      /DATABASE_MIGRATION_URL is not set/,
    );
    expect(() => assertLocalDevDatabase(env({ DATABASE_URL: 'not a url' }))).toThrow(
      /DATABASE_URL is not a valid/,
    );
  });
});

describe('seed: development platform admin', () => {
  const owner = (host: string, db: string) => ({ DATABASE_MIGRATION_URL: url('o', host, db) });

  it('only on the local dev or e2e database', () => {
    expect(maySeedPlatformAdmin(owner('localhost', 'jantrik'))).toBe(true);
    expect(maySeedPlatformAdmin(owner('127.0.0.1', 'jantrik_e2e'))).toBe(true);
    for (const db of ['jantrik_test', 'jantrik_staging', 'postgres']) {
      expect(maySeedPlatformAdmin(owner('localhost', db))).toBe(false);
    }
    for (const host of ['db.example.com', '10.0.0.5', 'staging.internal']) {
      expect(maySeedPlatformAdmin(owner(host, 'jantrik'))).toBe(false);
    }
  });

  it('never in production, never without a URL', () => {
    expect(maySeedPlatformAdmin({ ...owner('localhost', 'jantrik'), NODE_ENV: 'production' })).toBe(
      false,
    );
    expect(maySeedPlatformAdmin({})).toBe(false);
    expect(maySeedPlatformAdmin({ DATABASE_MIGRATION_URL: 'not a url' })).toBe(false);
  });
});

describe('the demo seed guard (JANTRIK_DEMO)', () => {
  const demo = (db: string, appDb = db) => ({
    JANTRIK_DEMO: 'true',
    DATABASE_MIGRATION_URL: url('jantrik_owner', 'postgres', db),
    DATABASE_URL: url('jantrik_app', 'postgres', appDb),
  });

  it('changes nothing without the flag', () => {
    expect(() => assertDemoSeedTarget(env())).not.toThrow();
    expect(() => assertDemoSeedTarget({ ...env(), JANTRIK_DEMO: 'false' })).not.toThrow();
  });

  it('seeds only a database named *_demo, the same for both logins', () => {
    expect(() => assertDemoSeedTarget(demo('jantrik_next_demo'))).not.toThrow();
    expect(() => assertDemoSeedTarget(demo('jantrik'))).toThrow('does not end in _demo');
    expect(() => assertDemoSeedTarget(demo('jantrik_demo_old'))).toThrow('does not end in _demo');
    expect(() => assertDemoSeedTarget(demo('jantrik_next_demo', 'jantrik_demo'))).toThrow(
      'different databases',
    );
    expect(() => assertDemoSeedTarget({ JANTRIK_DEMO: '1' })).toThrow('DATABASE_MIGRATION_URL');
  });

  it('a platform admin is never seeded on a demo database, even on this machine', () => {
    expect(
      maySeedPlatformAdmin({
        NODE_ENV: 'development',
        JANTRIK_DEMO: 'true',
        DATABASE_MIGRATION_URL: url('jantrik_owner', 'localhost', 'jantrik_next_demo'),
        DATABASE_URL: url('jantrik_app', 'localhost', 'jantrik_next_demo'),
      }),
    ).toBe(false);
  });

  it('reads the flag as the API does: off words are off, anything else is on', () => {
    for (const off of ['no', 'off', 'N', ' false ']) {
      expect(() => assertDemoSeedTarget({ ...env(), JANTRIK_DEMO: off })).not.toThrow();
    }
    expect(() => assertDemoSeedTarget({ ...env(), JANTRIK_DEMO: 'maybe' })).toThrow('_demo');
  });
});
