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
mkdir -p "$work"
overrides="$(pwd)/tests/integration/provider-config.toml"
(cd "$work" && "$cli" init >"$tmp/init.log" 2>&1) || { echo 'Could not initialize local provider defaults.'; exit 1; }
cp -R supabase/migrations "$work/supabase/"
python3 - "$work/supabase/config.toml" "$overrides" <<'PATCH_CONFIG'
import json, pathlib, re, sys, tomllib
p = pathlib.Path(sys.argv[1])
defaults = p.read_text()
overrides = tomllib.loads(pathlib.Path(sys.argv[2]).read_text())
def sections(node, prefix=""):
    plain = {}
    for key, value in node.items():
        if isinstance(value, dict):
            yield from sections(value, ".".join(filter(None, (prefix, key))))
        else:
            plain[key] = value
    if plain:
        yield prefix, plain
for section, options in sections(overrides):
    headers = list(re.finditer(r"(?m)^\s*\[([\w.]+)\]\s*$", defaults))
    if section:
        target = next((match for match in headers if match.group(1) == section), None)
        if not target:
            defaults = defaults.rstrip() + "\n\n[" + section + "]\n"
            target = list(re.finditer(r"(?m)^\s*\[([\w.]+)\]\s*$", defaults))[-1]
            headers = [*headers, target]
        start = target.end()
        end = next((h.start() for h in headers if h.start() > target.start()), len(defaults))
    else:
        start, end = 0, (headers[0].start() if headers else len(defaults))
    body = defaults[start:end]
    for key, value in options.items():
        row = key + " = " + json.dumps(value)
        pattern = rf"(?m)^{re.escape(key)}\s*=.*$"
        if re.search(pattern, body):
            body = re.sub(pattern, lambda _: row, body, count=1)
        else:
            body = body.rstrip() + "\n" + row + "\n"
    defaults = defaults[:start] + body + "\n" + defaults[end:]
tomllib.loads(defaults)
p.write_text(defaults)
PATCH_CONFIG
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
    python3 - "$tmp/start.log" <<'SAFE_DIAGNOSTIC'
import pathlib, re, sys
text = pathlib.Path(sys.argv[1]).read_text(errors="replace")
fields = sorted(set(re.findall(r"\b(?:auth|db|api|inbucket|studio|storage)\.[a-z_][a-z0-9_.]{2,50}\b", text)))
if fields:
    print("Configuration field names: " + ", ".join(fields[:10]))
for label, pattern in [("missing local config",r"(?:no|missing|not found).{0,40}config\.toml"),
  ("unknown or unsupported field",r"unknown.{0,20}(?:field|key|option)|invalid keys"),
  ("required field empty",r"required|must not be empty"),("signing key path/read",r"signing.{0,20}key.{0,60}(?:read|path|missing)"),
  ("JWK structure",r"(?:JWK|JWT).{0,80}(?:parse|decode|invalid)"),("project identifier",r"project.?id"),
  ("Docker connection",r"docker daemon"),("bind/port",r"address already in use|bind:")]:
    if re.search(pattern,text,re.I):
        print("Matched diagnostic: " + label)
SAFE_DIAGNOSTIC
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
