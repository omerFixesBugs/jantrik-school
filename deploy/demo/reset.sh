#!/bin/sh
# The demo server's nightly reset (docs/deploy-demo.md): fresh demo institutes every night at 3:00
# Dhaka. It builds the new database next to the live one (migrations, then the demo seed, whose
# dates follow today), swaps the two in seconds with the API and the worker stopped, empties Redis
# (sessions, codes, queues, limits) and starts them again. If the API is not healthy within two
# minutes, the old database goes back. Run by the deploy user's cron, from the repository:
#   0 21 * * * /srv/jantrik/deploy/demo/reset.sh >> /srv/jantrik/demo-reset.log 2>&1
# (21:00 UTC is 03:00 in Dhaka.) It refuses anything but a demo server: the compose override must
# be deploy/demo/compose.demo.yml and the database's name must end in _demo.
set -eu

here=$(cd "$(dirname "$0")/.." && pwd) # deploy/
repo=$(cd "$here/.." && pwd)
compose="$here/compose.sh"
env_file="${JANTRIK_ENV_FILE:-$here/.env.prod}"
network=jantrik-prod_default # the compose project's network (name: jantrik-prod)

log() { echo "demo-reset $(date -u +%Y-%m-%dT%H:%M:%SZ): $*"; }
die() {
  log "$*" >&2
  exit 1
}

# A plain KEY=value of the settings file (compose.sh has checked its form), without quotes.
value() {
  sed -n "s/^$1=//p" "$env_file" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

[ -f "$env_file" ] || die "$env_file not found"
cmp -s "$here/demo/compose.demo.yml" "$here/docker-compose.override.yml" ||
  die "deploy/docker-compose.override.yml is not deploy/demo/compose.demo.yml: this is not a demo server"
live=$(value POSTGRES_DB_NAME)
case "$live" in
  *[!a-z0-9_]* | '') die "POSTGRES_DB_NAME may hold only a-z, 0-9 and _ (got '$live')" ;;
  *_demo) ;;
  *) die "POSTGRES_DB_NAME must end in _demo (got '$live'): this is not a demo database" ;;
esac
base=${live%_demo}
next="${base}_next_demo"
old="${base}_old_demo"
failed="${base}_failed_demo"
owner_pw=$(value DB_OWNER_PASSWORD)
app_pw=$(value DB_APP_PASSWORD)
[ -n "$owner_pw" ] && [ -n "$app_pw" ] || die "DB_OWNER_PASSWORD and DB_APP_PASSWORD must be set"

# The superuser inside the Postgres container (127.0.0.1 is trusted there: no password).
admin_sql() {
  "$compose" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d postgres "$@"
}

api_healthy() {
  i=0
  while [ "$i" -lt 60 ]; do
    if "$compose" exec -T api node -e \
      "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" \
      >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 2
  done
  return 1
}

seed_env=$(mktemp)
chmod 600 "$seed_env"
trap 'rm -f "$seed_env"' EXIT INT TERM

log "1/6 a new database, $next"
admin_sql -c "DROP DATABASE IF EXISTS \"$next\" WITH (FORCE)"
# The same roles script as the first start: creates the database and applies database-setup.sql.
"$compose" exec -T -e JANTRIK_DB_NAME="$next" postgres sh /jantrik/postgres/create-roles.sh

log "2/6 the migrations and the templates"
DATABASE_MIGRATION_URL="postgresql://jantrik_owner:${owner_pw}@postgres:5432/${next}" \
  "$compose" run --rm --no-deps -e DATABASE_MIGRATION_URL migrate

log "3/6 the demo institutes"
# The seed lives in the build stage (the production images do not carry it). Cached after a
# deploy, so this takes seconds. The seed itself refuses a database not named *_demo here.
docker build -q --target build-api -t jantrik-demo-seed "$repo" >/dev/null
{
  echo "NODE_ENV=development"
  echo "JANTRIK_DEMO=true"
  echo "DATABASE_MIGRATION_URL=postgresql://jantrik_owner:${owner_pw}@postgres:5432/${next}"
  echo "DATABASE_URL=postgresql://jantrik_app:${app_pw}@postgres:5432/${next}"
} >"$seed_env"
docker run --rm --network "$network" --env-file "$seed_env" jantrik-demo-seed \
  pnpm --filter @jantrik/db db:seed

log "4/6 the swap (the API and the worker stop for a few seconds)"
"$compose" stop api worker
admin_sql <<SQL
DROP DATABASE IF EXISTS "$old" WITH (FORCE);
-- Nobody may connect while the names change (the Postgres health check connects too).
ALTER DATABASE "$live" WITH ALLOW_CONNECTIONS false;
ALTER DATABASE "$next" WITH ALLOW_CONNECTIONS false;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname IN ('$live', '$next') AND pid <> pg_backend_pid();
ALTER DATABASE "$live" RENAME TO "$old";
ALTER DATABASE "$next" RENAME TO "$live";
ALTER DATABASE "$live" WITH ALLOW_CONNECTIONS true;
SQL

log "5/6 Redis emptied (sessions, codes, queues, limits)"
"$compose" exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli FLUSHALL' >/dev/null

log "6/6 starting the API and the worker"
"$compose" up -d api worker
if api_healthy; then
  admin_sql -c "DROP DATABASE IF EXISTS \"$old\" WITH (FORCE)"
  log "done: $live holds fresh demo institutes"
  exit 0
fi

log "the API is not healthy on the new database: putting the old one back"
"$compose" stop api worker
admin_sql <<SQL
DROP DATABASE IF EXISTS "$failed" WITH (FORCE);
ALTER DATABASE "$live" WITH ALLOW_CONNECTIONS false;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE datname = '$live' AND pid <> pg_backend_pid();
ALTER DATABASE "$live" RENAME TO "$failed";
ALTER DATABASE "$old" RENAME TO "$live";
ALTER DATABASE "$live" WITH ALLOW_CONNECTIONS true;
SQL
"$compose" exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli FLUSHALL' >/dev/null
"$compose" up -d api worker
die "reset failed: yesterday's demo is back; the new database is kept as $failed for a look"
