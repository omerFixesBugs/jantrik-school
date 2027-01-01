import { execSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { E2E_REDIS_URL } from '../playwright.config';

const E2E_DATABASE = 'jantrik_e2e';

/** True only for a connection URL whose database is exactly jantrik_e2e. */
const isE2eDatabase = (url: string | undefined): boolean => {
  if (!url) return false;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) === E2E_DATABASE;
  } catch {
    return false;
  }
};

/**
 * `prisma migrate reset`, tried up to three times. Prisma first drops the whole schema; if that
 * fails, it falls back to dropping table by table, which stops at a table that another table's
 * policy reads (P3016: "policy users_visible on table users depends on table memberships"). CI
 * saw that once (24 Dec 2026), at the proxy run's start right after the main run had passed. A
 * failed attempt is printed and tried again from the start.
 */
async function resetDatabase(root: string, env: NodeJS.ProcessEnv): Promise<void> {
  const tries = 3;
  for (let attempt = 1; ; attempt += 1) {
    try {
      // Prisma 7's reset applies every migration but does not seed; the seed is the next step.
      execSync('pnpm --filter @jantrik/db exec prisma migrate reset --force', {
        cwd: root,
        env,
        stdio: 'pipe',
      });
      return;
    } catch (error) {
      if (attempt === tries) throw error;
      const why = error instanceof Error ? error.message : String(error);
      console.warn(
        `global-setup: reset attempt ${attempt} of ${tries} failed; again in 5 s.\n${why}`,
      );
      await sleep(5000);
    }
  }
}

/**
 * Every run starts from the same data: drop and re-migrate jantrik_e2e, seed it, open sign-up
 * there, and flush the e2e Redis DB (SMS outbox, rate-limit counters). Refuses any database not
 * named jantrik_e2e.
 */
export default async function globalSetup(): Promise<void> {
  const root = path.resolve(import.meta.dirname, '../../..');
  const ownerUrl = process.env['DATABASE_MIGRATION_URL_E2E'];
  const appUrl = process.env['DATABASE_URL_E2E'];
  if (!isE2eDatabase(ownerUrl) || !isE2eDatabase(appUrl)) {
    throw new Error(`DATABASE_URL_E2E / DATABASE_MIGRATION_URL_E2E must point at ${E2E_DATABASE}`);
  }
  if (!/\/([1-9]|1[0-5])$/.test(E2E_REDIS_URL)) {
    throw new Error('REDIS_URL_E2E must select a non-zero Redis database (it is flushed)');
  }

  const env = { ...process.env, DATABASE_MIGRATION_URL: ownerUrl, DATABASE_URL: appUrl };
  await resetDatabase(root, env);
  execSync('pnpm --filter @jantrik/db db:seed', { cwd: root, env, stdio: 'pipe' });
  // Sign-up open, in this database only (self-serve step 6b, SS-6b.11): the migration leaves it
  // CLOSED. Set here, not through the platform's card (6c), so no spec needs an admin for it.
  // start.spec signs up through /start; platform-signup.spec sets "Needs approval" and opens it
  // again at its end.
  execSync('pnpm --filter @jantrik/db exec prisma db execute --stdin', {
    cwd: root,
    env,
    stdio: 'pipe',
    input: "UPDATE platform_settings SET signup_mode = 'OPEN' WHERE id = 1;",
  });

  const redis = new Redis(E2E_REDIS_URL);
  try {
    await redis.flushdb();
  } finally {
    await redis.quit();
  }
}
