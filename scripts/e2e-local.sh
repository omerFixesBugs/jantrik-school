#!/usr/bin/env bash
# Local Playwright against the scratch database jantrik_e2e, and no other database.
#
#   scripts/e2e-local.sh [--no-build] [playwright args...]
#   scripts/e2e-local.sh e2e/diary.spec.ts           # paths are relative to apps/web
#
# The e2e global setup drops, re-migrates and seeds jantrik_e2e on every run. This script passes
# every database URL inline, each pointing at jantrik_e2e: the logins come from the environment
# or .env, which is only read, never written. It stops if any URL would name another database.
# The owner consented (14 Dec 2026) to AI agents creating and resetting jantrik_e2e only, so
# Prisma's reset guard is given that consent here; it covers no other database.
# Stop the dev servers first (ports 3000 and 4000).
set -euo pipefail
cd "$(dirname "$0")/.."

build=1
if [ "${1-}" = "--no-build" ]; then
  build=0
  shift
fi

# NUL-separated KEY=VALUE pairs, so no URL is printed or split; the last one marks success.
E2E_LOCAL_OK=
while IFS= read -r -d '' kv; do export "$kv"; done < <(
  node - <<'NODE'
const fs = require('node:fs');
const { parseEnv } = require('node:util');
const E2E = 'jantrik_e2e';
const file = fs.existsSync('.env') ? parseEnv(fs.readFileSync('.env', 'utf8')) : {};
const get = (k) => process.env[k] || file[k];
const onE2e = (url) => {
  const u = new URL(url);
  u.pathname = `/${E2E}`;
  return u.toString();
};
const app = get('DATABASE_URL_E2E') || get('DATABASE_URL');
const owner = get('DATABASE_MIGRATION_URL_E2E') || get('DATABASE_MIGRATION_URL');
if (!app || !owner) {
  console.error('e2e-local: DATABASE_URL and DATABASE_MIGRATION_URL are not set (see .env.example)');
  process.exit(1);
}
const out = { DATABASE_URL_E2E: onE2e(app), DATABASE_MIGRATION_URL_E2E: onE2e(owner) };
out.DATABASE_URL = out.DATABASE_URL_E2E;
out.DATABASE_MIGRATION_URL = out.DATABASE_MIGRATION_URL_E2E;
for (const k of ['DATABASE_PLATFORM_URL', 'DATABASE_LOGIN_URL', 'DATABASE_INGEST_URL']) {
  if (get(k)) out[k] = onE2e(get(k));
}
for (const [k, v] of Object.entries(out)) {
  if (decodeURIComponent(new URL(v).pathname.slice(1)) !== E2E) {
    console.error(`e2e-local: ${k} does not point at ${E2E}`);
    process.exit(1);
  }
  process.stdout.write(`${k}=${v}\0`);
}
process.stdout.write('E2E_LOCAL_OK=1\0');
NODE
)
if [ "$E2E_LOCAL_OK" != 1 ]; then
  echo "e2e-local: stopped, nothing was reset" >&2
  exit 1
fi
unset DATABASE_URL_TEST DATABASE_MIGRATION_URL_TEST
export PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION="Owner's consent, 14 Dec 2026: create and reset ONLY the scratch database jantrik_e2e (DATABASE_URL inline; never the main jantrik DB, never edit .env)."

if [ "$build" = 1 ]; then
  rm -rf apps/web/.next/cache/turbopack
  pnpm build
fi
pnpm --filter @jantrik/web exec playwright test "$@"
