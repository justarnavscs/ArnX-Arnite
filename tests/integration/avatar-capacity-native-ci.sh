#!/usr/bin/env bash
set -euo pipefail
umask 077
# No project credentials, local provider config, Docker, or external database.
unset DATABASE_URL PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGSSLMODE SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_URL SUPABASE_SECRET_KEY VITE_SUPABASE_URL VITE_SUPABASE_PUBLISHABLE_KEY
test "${GITHUB_ACTIONS:-}" = true
bindir=/usr/lib/postgresql/16/bin
test -x "$bindir/initdb" && test -x "$bindir/pg_ctl" && test -x "$bindir/createdb"
tmp="$(mktemp -d "${RUNNER_TEMP:?}/arnite-avatar-capacity.XXXXXX")"
cleanup() {
  "$bindir/pg_ctl" -D "$tmp/pgdata" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
# Dedicated disposable runner cluster with no access except local IPv4.
"$bindir/initdb" -D "$tmp/pgdata" -U arnite_capacity_fixture --auth-local=trust --auth-host=trust >"$tmp/init.log" 2>&1 || { echo 'Disposable PostgreSQL init failed.'; exit 1; }
"$bindir/pg_ctl" -D "$tmp/pgdata" -o "-h 127.0.0.1 -p 55439 -k $tmp" -l "$tmp/server.log" -w start >/dev/null 2>&1 || { echo 'Disposable PostgreSQL startup failed.'; exit 1; }
"$bindir/createdb" -h 127.0.0.1 -p 55439 -U arnite_capacity_fixture arnite_avatar_capacity_fixture
ARNITE_CAPACITY_NATIVE_FIXTURE=true node --test tests/integration/avatar-capacity-native.test.mjs
