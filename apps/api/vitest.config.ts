import path from 'node:path';
import { config } from 'dotenv';
import { defineConfig } from 'vitest/config';

// e2e tests run against the real jantrik_test database and Redis DB 1 (docker compose up -d).
config({ path: path.resolve(import.meta.dirname, '../../.env'), quiet: true });

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see .env.example)`);
  return value;
};

/**
 * The API tests' own database, when DATABASE_URL_API_TEST and DATABASE_MIGRATION_URL_API_TEST
 * are set (both, on the same database): `pnpm test` runs these tests at the same time as the db
 * package's, which use DATABASE_URL_TEST, so in CI the two never share a database. Unset (an
 * older local volume has no jantrik_api_test), the API tests use DATABASE_URL_TEST, as before.
 */
const ownUrl = process.env['DATABASE_URL_API_TEST'];
const ownMigrationUrl = process.env['DATABASE_MIGRATION_URL_API_TEST'];
if (
  Boolean(ownUrl) !== Boolean(ownMigrationUrl) ||
  (ownUrl && ownMigrationUrl && new URL(ownUrl).pathname !== new URL(ownMigrationUrl).pathname)
) {
  throw new Error(
    'Set DATABASE_URL_API_TEST and DATABASE_MIGRATION_URL_API_TEST together, on the same database',
  );
}
const testUrl = (): string => ownUrl || required('DATABASE_URL_TEST');
const testMigrationUrl = (): string => ownMigrationUrl || required('DATABASE_MIGRATION_URL_TEST');

/**
 * The platform login (user and password of DATABASE_PLATFORM_URL) on the test database: server,
 * port and database always come from the test database's URL, so the tests never reach another.
 */
const platformUrl = (): string => {
  const url = new URL(testUrl());
  const login = new URL(required('DATABASE_PLATFORM_URL'));
  url.username = login.username;
  url.password = login.password;
  return url.toString();
};

/** The password login's login (DATABASE_LOGIN_URL) on the test database, derived like the platform one. */
const loginUrl = (): string => {
  const url = new URL(testUrl());
  const login = new URL(required('DATABASE_LOGIN_URL'));
  url.username = login.username;
  url.password = login.password;
  return url.toString();
};

/** The device receiver's login (DATABASE_INGEST_URL) on the test database, derived like the platform one. */
const ingestUrl = (): string => {
  const url = new URL(testUrl());
  const login = new URL(required('DATABASE_INGEST_URL'));
  url.username = login.username;
  url.password = login.password;
  return url.toString();
};

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['src/**/*.spec.ts', 'test/**/*.e2e-spec.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    // One app (and one BullMQ worker) at a time, so queued SMS reach the right test.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testUrl(),
      DATABASE_PLATFORM_URL: platformUrl(),
      DATABASE_LOGIN_URL: loginUrl(),
      DATABASE_INGEST_URL: ingestUrl(),
      // The test files' owner client (test/support/platform.ts and others): the same database.
      DATABASE_MIGRATION_URL_TEST: testMigrationUrl(),
      REDIS_URL: process.env['REDIS_URL_TEST'] ?? 'redis://localhost:6379/1',
      QUEUE_PREFIX: 'jantrik-test',
      JWT_ACCESS_SECRET: 'test-only-access-secret-0123456789abcdefghij',
      OTP_PEPPER: 'test-only-otp-pepper-0123456789abcdefghijklm',
      SMS_PROVIDER: 'memory',
      // Online payments: SSLCommerz is an address nothing listens on, so no test can reach the
      // real one (sandbox included); a test that needs it starts the fake SSLCommerz and passes
      // its address to createHarness (test/support/fake-sslcommerz.ts).
      SSLCOMMERZ_BASE_URL: 'http://127.0.0.1:9',
      // The public admission form's Turnstile check, without Cloudflare (docs/admission.md).
      TURNSTILE_PROVIDER: 'fake',
      COOKIE_SECURE: 'true',
      // A developer's .env may enable phone testing; tests never run with it.
      DEV_LAN: 'false',
      // The public sign-up is closed until the approved Terms are published (SIGNUP_TERMS_PUBLISHED,
      // SS-6c.12): the tests take them as published (env.ts allows it under NODE_ENV=test only).
      // A test of the closed side turns SignupTermsGate off itself.
      JANTRIK_TEST_TERMS_PUBLISHED: 'true',
      // Tests send X-Forwarded-For to simulate different client IPs.
      TRUST_PROXY: 'true',
      // The test harness boots the device receiver itself.
      INGEST_IN_PROCESS: 'false',
      INGEST_TRUST_PROXY: 'true',
      // The platform app's origin as the tests' requests claim it (X-Forwarded-Host, Origin):
      // platform-auth.e2e-spec.ts → the host and Origin check. The env is validated once, when
      // AppModule is imported, so this cannot be set per test file.
      PLATFORM_ORIGINS: 'http://localhost:3000',
    },
  },
});
