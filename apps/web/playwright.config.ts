import path from 'node:path';
import nextEnv from '@next/env';
import { defineConfig, devices } from '@playwright/test';

// End-to-end: the built API and web app against the seeded jantrik_e2e database.
// Build first (`pnpm build`); stop any dev servers on ports 3000/4000. The browser reaches the API
// on the web's own origin, under /api, through Next's rewrite (plan C, C2).
nextEnv.loadEnvConfig(path.resolve(import.meta.dirname, '../..'));

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see .env.example)`);
  return value;
};

export const E2E_REDIS_URL = process.env['REDIS_URL_E2E'] ?? 'redis://localhost:6379/2';

/**
 * The proxy run (plan C, PC-7; CI only, after the main run): the API and the web app's
 * standalone server (as in the production image, no /api rewrite) behind the real
 * deploy/Caddyfile, with Caddy serving https://app.localhost:8443 and
 * https://platform.localhost:8443 from its own local CA, so the cookies are Secure as in
 * production (8443, not 443: the CI runner sometimes had 443 taken; ci.yml → Start Caddy), and
 * https://device.localhost:8443 in front of the device receiver (10b). A few specs and the probes
 * (proxy-probes.spec.ts) run against it. Never run locally.
 */
export const PROXY_RUN = process.env['E2E_PROXY'] === '1';
/** The institute app's origin; the API is at `${APP_URL}/api`. */
export const APP_URL = PROXY_RUN ? 'https://app.localhost:8443' : 'http://localhost:3000';
/** The platform's origin: its own host behind Caddy, the app's origin otherwise (as in development). */
export const PLATFORM_URL = PROXY_RUN ? 'https://platform.localhost:8443' : APP_URL;

/** The specs the proxy run repeats behind Caddy, and its probes (which only it runs). */
const PROXY_SPECS = [
  'auth',
  'session',
  'boot-refresh',
  'platform',
  'verify',
  'institute-export',
  'same-origin',
  'proxy-probes',
].map((name) => `**/${name}.spec.ts`);

/** The fake SSLCommerz the API talks to in the suite (never SSLCommerz itself). */
export const FAKE_SSLCOMMERZ_URL = 'http://127.0.0.1:4090';

/**
 * The day the whole suite lives on, so no test depends on the real date or weekday: a Wednesday,
 * a working day in the demo calendar (Fridays and 21 Feb, 26 Mar, 16 Dec are holidays), inside
 * the demo year 2026, with the demo's dues owed from August. The seed, the API (NODE_ENV=test)
 * and these specs read it through `todayIn`; timestamps (sessions, codes) stay real.
 */
export const E2E_TODAY = '2026-10-21';
process.env['JANTRIK_TEST_TODAY'] = E2E_TODAY;

/**
 * The platform login (user and password of DATABASE_PLATFORM_URL) on the e2e database: server,
 * port and database always come from DATABASE_URL_E2E.
 */
const platformUrl = (): string => {
  const url = new URL(required('DATABASE_URL_E2E'));
  const login = new URL(required('DATABASE_PLATFORM_URL'));
  url.username = login.username;
  url.password = login.password;
  return url.toString();
};

/** The password login's login (DATABASE_LOGIN_URL) on the e2e database, derived like the platform one. */
const loginUrl = (): string => {
  const url = new URL(required('DATABASE_URL_E2E'));
  const login = new URL(required('DATABASE_LOGIN_URL'));
  url.username = login.username;
  url.password = login.password;
  return url.toString();
};

/** The device receiver's login (DATABASE_INGEST_URL) on the e2e database, derived like the platform one. */
const ingestUrl = (): string => {
  const url = new URL(required('DATABASE_URL_E2E'));
  const login = new URL(required('DATABASE_INGEST_URL'));
  url.username = login.username;
  url.password = login.password;
  return url.toString();
};

export default defineConfig({
  testDir: './e2e',
  ...(PROXY_RUN ? { testMatch: PROXY_SPECS } : { testIgnore: ['**/proxy-probes.spec.ts'] }),
  globalSetup: './e2e/global-setup.ts',
  // Tests share seeded demo users; run them one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: APP_URL,
    // Caddy's local CA (the proxy run): the browser is not told to trust it.
    ...(PROXY_RUN ? { ignoreHTTPSErrors: true } : {}),
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
    // Count-ups and draw-ins land on their final state at once (docs/design.md → Motion).
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node dist/main.js',
      cwd: path.resolve(import.meta.dirname, '../api'),
      url: 'http://localhost:4000/health',
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        ...(process.env as Record<string, string>),
        NODE_ENV: 'test',
        API_PORT: '4000',
        DATABASE_URL: required('DATABASE_URL_E2E'),
        DATABASE_PLATFORM_URL: platformUrl(),
        DATABASE_LOGIN_URL: loginUrl(),
        DATABASE_INGEST_URL: ingestUrl(),
        INGEST_IN_PROCESS: 'true',
        // The proxy run: 4080, as in production, where Caddy's device host sends /hik/*
        // (proxy-probes.spec.ts; ci.yml → Start Caddy).
        INGEST_PORT: PROXY_RUN ? '4080' : '4280',
        INGEST_PUBLIC_PORT: PROXY_RUN ? '4080' : '4280',
        INGEST_TRUST_PROXY: 'true',
        REDIS_URL: E2E_REDIS_URL,
        QUEUE_PREFIX: 'jantrik-e2e',
        SMS_PROVIDER: 'outbox',
        // The public admission form: the test stand-in's token passes, Cloudflare is never called.
        TURNSTILE_PROVIDER: 'fake',
        // The apply spec asks twice for a code to one phone (the form, then the status page).
        ADMISSION_OTP_PHONE_COOLDOWN_SEC: '1',
        // A developer's .env may enable phone testing (dev only); e2e never runs with it.
        DEV_LAN: 'false',
        // One machine plays every user at test speed: the general request limits (300 a minute
        // per person, 600 per IP) turned a fast run's owner requests into 429s. Login and code
        // limits (auth.spec tests them) stay as they are.
        RATE_LIMIT_USER_PER_MIN: '3000',
        RATE_LIMIT_IP_PER_MIN: '6000',
        // The browser's calls come through a proxy on this machine: Next's rewrite, and Caddy in
        // the proxy run (plan C, C2). Their X-Forwarded-Host is the page's host.
        TRUST_PROXY: 'loopback',
        // The platform's own origin (the app's in the main run, as in development).
        PLATFORM_ORIGINS: PLATFORM_URL,
        // Online payments (docs/payments.md): the fake SSLCommerz below, never SSLCommerz itself,
        // and a public address so an institute can turn online payments on: the web's origin,
        // under /api (plan C, C7).
        SSLCOMMERZ_BASE_URL: FAKE_SSLCOMMERZ_URL,
        API_PUBLIC_URL: `${APP_URL}/api`,
        // Where the payer's browser comes back to from the gateway (P7a2).
        WEB_PUBLIC_URL: APP_URL,
        // Self-serve 6c (SS-6c.2): the platform's sign-up card may open sign-up, as once the
        // approved Terms are published. Honoured only with NODE_ENV=test.
        JANTRIK_TEST_TERMS_PUBLISHED: 'true',
      },
    },
    {
      // The fake SSLCommerz (apps/api/scripts/fake-sslcommerz.ts): the sandbox's three APIs and a
      // payer page, on this machine only.
      command: 'pnpm payments:fake',
      cwd: path.resolve(import.meta.dirname, '../api'),
      url: `${FAKE_SSLCOMMERZ_URL}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { ...(process.env as Record<string, string>), FAKE_SSLCOMMERZ_PORT: '4090' },
    },
    PROXY_RUN
      ? {
          // As in the production image: the standalone server (CI builds it with
          // NEXT_OUTPUT=standalone first), which has no /api rewrite, so only Caddy can send /api
          // to the API (proxy-probes.spec.ts checks the web server answers 404 there).
          command: 'node .next/standalone/apps/web/server.js',
          cwd: import.meta.dirname,
          url: 'http://127.0.0.1:3000/login',
          reuseExistingServer: false,
          timeout: 60_000,
          // HOSTNAME is the machine's name on CI runners: the server would listen there instead.
          env: { ...(process.env as Record<string, string>), PORT: '3000', HOSTNAME: '127.0.0.1' },
        }
      : {
          command: 'pnpm start',
          cwd: import.meta.dirname,
          url: 'http://localhost:3000/login',
          reuseExistingServer: false,
          timeout: 60_000,
        },
  ],
});
