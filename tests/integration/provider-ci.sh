#!/usr/bin/env bash
set -euo pipefail
umask 077
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_URL SUPABASE_SECRET_KEY VITE_SUPABASE_URL VITE_SUPABASE_PUBLISHABLE_KEY DATABASE_URL
export DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1
tmp="${RUNNER_TEMP:?}/arnite-provider-isolated"
mkdir -p "$tmp"
cli="$tmp/supabase"
release="https://github.com/supabase/cli/releases/download/v3.7.0/supabase_3.7.0_linux_amd64.tar.gz"
curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location "$release" -o "$tmp/cli.tar.gz"
echo "d2e87eaf79f96dce47c3fbfb116e0e83afdd8d4bc8c5ef83261d4eb074e6b3c1  $tmp/cli.tar.gz" | sha256sum --check --status
tar -xzf "$tmp/cli.tar.gz" -C "$tmp" supabase
test "$("$cli" --version)" = "3.7.0"
work="$tmp/project"
mkdir -p "$work/supabase"
cp -R supabase/migrations "$work/supabase/"
cp tests/integration/provider-config.toml "$work/supabase/config.toml"
node --input-type=module - "$work/supabase/provider-signing-keys.json" <<'KEYGEN'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
const { privateKey } = generateKeyPairSync('ec', {namedCurve:'P-256'})
const key = {...privateKey.export({format:'jwk'}), kid:randomUUID(), alg:'ES256', use:'sig', key_ops:['sign','verify']}
writeFileSync(process.argv[2], JSON.stringify([key]), {mode:0o600})
KEYGEN
clean_up() {
  (cd "$work" && "$cli" stop --no-backup >"$tmp/stop.log" 2>&1) || true
  rm -rf -- "$tmp"
}
trap clean_up EXIT
echo 'Starting Supabase CLI 3.7.0 local services'
if ! (cd "$work" && "$cli" start --exclude realtime,storage-api,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor >"$tmp/start.log" 2>&1); then
  # Never print raw CLI/container logs: startup may include credentials.
  echo 'Local provider startup failed before the synthetic tests.'
  docker ps -a --format '{{.Names}}: {{.Status}}' | grep '^supabase_.*_arnite_auth_ci:' || true
  if grep -qiE 'manifest unknown|failed to pull|pull access denied|toomanyrequests' "$tmp/start.log"; then
    echo 'Provider startup reported a container image pull failure.'
  elif grep -qiE 'migration|SQLSTATE' "$tmp/start.log"; then
    echo 'Provider startup reported a migration error.'
  elif grep -qiE 'config' "$tmp/start.log"; then
    echo 'Provider startup reported a configuration error.'
  fi
  exit 1
fi
(
  cd "$work"
  "$cli" status -o env >"$tmp/connection.env" 2>"$tmp/status.log"
)
echo 'Pinned local provider images:'
docker inspect --format '{{.Config.Image}} {{.Image}}' supabase_auth_arnite_auth_ci supabase_db_arnite_auth_ci supabase_rest_arnite_auth_ci
ARNITE_LOCAL_PROVIDER_ENV="$tmp/connection.env" node --test tests/integration/provider-account-moderation.test.mjs
