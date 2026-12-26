#!/usr/bin/env bash
set -euo pipefail
umask 077
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_URL SUPABASE_SECRET_KEY VITE_SUPABASE_URL VITE_SUPABASE_PUBLISHABLE_KEY DATABASE_URL
export DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1
tmp="${RUNNER_TEMP:?}/arnite-provider-isolated"
test ! -e "$tmp"
mkdir -m 700 "$tmp"
native="${ARNITE_PROVIDER_NATIVE_RUNTIME:-false}"
if [[ "$native" == true ]]; then
  # Supabase's official native runtime uses the actual ephemeral runner user's
  # writable home for its shared port registry; never spoof the OS account.
  export SUPABASE_HOME="$tmp/native-home" SUPABASE_EXPERIMENTAL_STACK=1 SUPABASE_LOCAL_LISTEN_ADDRESS=127.0.0.1 SUPABASE_NO_UPDATE_NOTIFIER=1
  mkdir -m 700 "$SUPABASE_HOME"
  # Refuse an unexpected pre-existing local service rather than running SQL against it.
  node --input-type=module -e 'import net from "node:net";for(const port of [54321,54322,54324]){const s=net.createServer();await new Promise((ok,fail)=>{s.once("error",fail);s.listen(port,"127.0.0.1",ok)});await new Promise(ok=>s.close(ok))}'
fi
cli="$tmp/supabase"
release="https://github.com/supabase/cli/releases/download/v3.7.0/supabase_3.7.0_linux_amd64.tar.gz"
curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location "$release" -o "$tmp/cli.tar.gz"
echo "d2e87eaf79f96dce47c3fbfb116e0e83afdd8d4bc8c5ef83261d4eb074e6b3c1  $tmp/cli.tar.gz" | sha256sum --check --status
tar -xzf "$tmp/cli.tar.gz" -C "$tmp" supabase
test "$("$cli" --version)" = "3.7.0"
work="$tmp/project"
mkdir -p "$work"
overrides="$(pwd)/tests/integration/provider-phase2-config.toml"
(cd "$work" && "$cli" init >"$tmp/init.log" 2>&1) || { echo 'Could not initialize local provider defaults.'; exit 1; }
mkdir -p "$work/supabase/migrations"
cp supabase/migrations/20261211005443_arnite_accounts.sql \
  supabase/migrations/20261211011113_arnite_roles_and_blog.sql \
  supabase/migrations/20261211035237_arnite_write_rate_limits.sql \
  supabase/migrations/20261214060731_arnite_owner_site_editor.sql \
  supabase/migrations/20261214071230_arnite_newsletter.sql \
  supabase/migrations/20261214071319_arnite_account_acknowledgments.sql \
  supabase/migrations/20261214072248_arnite_browser_push.sql \
  supabase/migrations/20261216163634_arnite_owner_notification_activity.sql \
  supabase/migrations/20261216170801_arnite_active_devices.sql \
  supabase/migrations/20261218010611_arnite_security_activity.sql \
  supabase/migrations/20261221100000_arnite_write_limit_coverage.sql \
  supabase/migrations/20261222004000_arnite_least_privilege_roles.sql "$work/supabase/migrations/"
cp docs/rollouts/arnite-general-native-moderation.sql "$work/supabase/migrations/20261224070100_general_native.sql"
cp docs/rollouts/arnite-general-native-promotion-guard.sql "$work/supabase/migrations/20261224070200_general_guard.sql"
# The native runtime may bootstrap a real storage relation even with Storage API
# excluded. Start the native baseline before installing the exact staff proposal,
# then inspect its actual ownership/RLS. Keep Docker fixture setup compatible.
if [[ "$native" != true ]]; then
cat > "$work/supabase/migrations/20261224070250_storage_fixture.sql" <<'STORAGE_FIXTURE'
create schema if not exists storage;
create table if not exists storage.objects(id uuid primary key);
alter table storage.objects enable row level security;
STORAGE_FIXTURE
cp docs/rollouts/arnite-staff-moderation.sql "$work/supabase/migrations/20261224070300_staff_native.sql"
fi
python3 - "$work/supabase/config.jsonc" "$overrides" "$native" <<'PATCH_CONFIG'
import json, pathlib, re, sys, tomllib
p = pathlib.Path(sys.argv[1])
text = p.read_text()
# Preserve strings such as http://... while stripping generated JSONC comments.
quoted = r'"(?:\\.|[^"\\])*"'
comments = re.compile(quoted + r'|//[^\r\n]*|/\*.*?\*/', re.S)
clean = comments.sub(lambda m: m.group(0) if m.group(0).startswith('"') else '', text)
trailing = re.compile(quoted + r'|,\s*(?=[}\]])')
clean = trailing.sub(lambda m: m.group(0) if m.group(0).startswith('"') else '', clean)
defaults = json.loads(clean)
overrides = tomllib.loads(pathlib.Path(sys.argv[2]).read_text())
def merge(target, patch):
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(target.get(key), dict):
            merge(target[key], value)
        else:
            target[key] = value
merge(defaults, overrides)
# This disposable native provider uses the actual Storage service and its own
# schema migrations; there are no seeded buckets, objects, or uploads.
if sys.argv[3] == "true":
    defaults.setdefault("storage", {})["enabled"] = True
p.write_text(json.dumps(defaults, indent=2) + "\n")
PATCH_CONFIG
node --input-type=module - "$work/supabase/provider-signing-keys.json" <<'KEYGEN'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
const { privateKey } = generateKeyPairSync('ec', {namedCurve:'P-256'})
const key = {...privateKey.export({format:'jwk'}), kid:randomUUID(), alg:'ES256', use:'sig', key_ops:['sign','verify']}
writeFileSync(process.argv[2], JSON.stringify([key]), {mode:0o600})
KEYGEN
clean_up() {
  if [[ "$native" == true ]]; then
    (cd "$work" && "$cli" stack destroy --yes >"$tmp/stop.log" 2>&1) || true
  else
    (cd "$work" && "$cli" stop --no-backup >"$tmp/stop.log" 2>&1) || true
  fi
  rm -rf -- "$tmp"
}
trap clean_up EXIT
if [[ "$native" == true ]]; then
  start_args=(start --runtime native --eager --exclude realtime,functions,studio,analytics,pooler)
  echo 'Starting Supabase CLI 3.7.0 verified native local services including Storage'
else
  start_args=(start --exclude realtime,storage-api,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor)
  echo 'Starting Supabase CLI 3.7.0 local services'
fi
if ! (cd "$work" && "$cli" "${start_args[@]}" >"$tmp/start.log" 2>&1); then
  # Never print raw CLI/container logs: startup may include credentials.
  echo 'Local provider startup failed before the synthetic tests.'
  if [[ "$native" != true ]]; then
    docker ps -a --format '{{.Names}}: {{.Status}}' | grep '^supabase_.*_arnite_auth_ci:' || true
  fi
  if grep -qiE 'manifest unknown|failed to pull|pull access denied|toomanyrequests' "$tmp/start.log"; then
    echo 'Provider startup reported a container image pull failure.'
  elif grep -qiE 'artifact|checksum|archive|download' "$tmp/start.log"; then
    echo 'Provider startup reported native artifact preparation failure.'
  elif grep -qiE 'migration|SQLSTATE' "$tmp/start.log"; then
    echo 'Provider startup reported a migration error.'
    grep -oE 'SQLSTATE[[:space:]:=]+[A-Z0-9]{5}' "$tmp/start.log" | sort -u | head -10 || true
    for relation in storage.objects arnite_private.staff_moderation_config arnite_private.staff_moderation_dispatch public.arnite_profiles; do
      if grep -Fqi "$relation" "$tmp/start.log"; then echo "Migration relation mentioned: $relation"; fi
    done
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
if [[ "$native" == true ]]; then
  (
    cd "$work"
    "$cli" stack status --output-format json >"$tmp/status.json" 2>"$tmp/status.log"
    "$cli" stack status --env --output-format text >"$tmp/connection.env" 2>>"$tmp/status.log"
  )
  python3 - "$tmp/status.json" <<'VERIFY_RUNTIME'
import json, pathlib, sys
status = json.loads(pathlib.Path(sys.argv[1]).read_text())
if status.get('runtime') != 'native':
    raise SystemExit('Expected verified native provider runtime.')
storage = [service for service in status.get('services', []) if service.get('service') == 'storage']
if len(storage) != 1 or storage[0].get('state') != 'running' or storage[0].get('health') != 'healthy':
    raise SystemExit('Expected actual running healthy native Storage service.')
print('Verified native provider and Storage runtime; exact CLI pin 3.7.0.')
VERIFY_RUNTIME
  # Artifact download verification is native CLI's own checksum path. Do not print
  # stack JSON, connection credentials, test seeds, or raw logs.
  # Install the exact proposal against this disposable baseline only. Check every
  # provider-owned relation rather than changing ownership/grants to force success.
  node --input-type=module - "$tmp/connection.env" <<'VERIFY_NATIVE_STORAGE_AND_PROPOSAL'
import {readFileSync} from 'node:fs'
import postgres from 'postgres'
const env=readFileSync(process.argv[2],'utf8').split(/\r?\n/)
function read(key) {
  const value=env.find(line=>line.startsWith(key+'='))?.slice(key.length+1)||''
  return value.replace(/^"(.*)"$/u,'$1').replace(/^'(.*)'$/u,'$1')
}
const api=read('API_URL'),url=new URL(read('DB_URL'))
if (!['http://127.0.0.1:54321','http://localhost:54321'].includes(api)||
    !['postgres:','postgresql:'].includes(url.protocol)||
    !['127.0.0.1','localhost'].includes(url.hostname)||url.port!=='54322'||
    url.pathname!=='/postgres'||url.username!=='postgres'||url.password!=='postgres'||url.search||url.hash)
  throw Error('Expected exact disposable loopback provider endpoints')
const db=postgres({host:'127.0.0.1',port:54322,database:'postgres',username:'postgres',password:'postgres',ssl:false,prepare:false,max:1,connect_timeout:3,onnotice:()=>{}})
const catalog=async()=>db`select r.rolname::text as table_owner,current_user::text as current_role,c.relrowsecurity,
  pg_has_role(current_user,c.relowner,'MEMBER') as member,
  pg_has_role(current_user,c.relowner,'USAGE') as inherits_owner,
  (select rolsuper from pg_roles where rolname=current_user) as superuser
  from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_roles r on r.oid=c.relowner
  where n.nspname='storage' and c.relname='objects'`
const roleName=value=>typeof value==='string'&&/^[a-z_][a-z0-9_]{0,62}$/.test(value)?value:'unknown'
let stage='catalog'
try {
  const rows=await catalog()
  if (rows.length!==1) throw Error('Actual native Storage service did not initialize storage.objects')
  console.log('Actual native storage relation retained; no ownership or grants modified.')
  const row=rows[0]
  console.log('Disposable storage catalog:',JSON.stringify({
    table_owner:roleName(row.table_owner),current_role:roleName(row.current_role),
    rls:row.relrowsecurity===true,member:row.member===true,inherits_owner:row.inherits_owner===true,superuser:row.superuser===true,
  }))
  if (row.relrowsecurity!==true) throw Error('Provider storage RLS missing; refusing to modify it')
  // Execute the unchanged source under the native provider's postgres role.
  // PostgreSQL authorizes each DDL statement; any denial aborts the transaction.
  stage='exact staff proposal'
  const proposal=readFileSync('docs/rollouts/arnite-staff-moderation.sql','utf8')
  await db.unsafe(proposal,[],{simple:true})
  stage='storage RLS policy readback'
  const policy=await db`select polpermissive,polcmd,polroles=array[(select oid from pg_roles where rolname='authenticated')] as role_exact,
    pg_get_expr(polqual,polrelid) as using_expr,pg_get_expr(polwithcheck,polrelid) as check_expr
    from pg_policy where polrelid='storage.objects'::regclass and polname='arnite_staff_restriction_fence'`
  if (policy.length!==1||policy[0].polpermissive!==false||policy[0].polcmd!=='*'||policy[0].role_exact!==true||
      !policy[0].using_expr?.includes('staff_account_access')||!policy[0].check_expr?.includes('staff_account_access'))
    throw Error('Expected exact restrictive storage policy')
  console.log('Exact stored restrictive storage policy confirmed.')
  await db`notify pgrst, 'reload schema'`
} catch (e) {
  const code=typeof e?.code==='string'&&/^[A-Z0-9]{5}$/.test(e.code)?e.code:'unavailable'
  const message=String(e?.message||'')
  const category=/must be owner of (?:table|relation) objects/i.test(message)?'storage.objects ownership denied':
    /permission denied for (?:table|schema|relation)/i.test(message)?'object permission denied':'operation failed'
  console.error('Disposable native migration failed:',stage,'SQLSTATE',code,category)
  // Map a database error cursor only to the unchanged, public static proposal.
  const position=Number(e?.position)
  if(stage==='exact staff proposal'&&Number.isSafeInteger(position)&&position>0){
    const source=readFileSync('docs/rollouts/arnite-staff-moderation.sql','utf8')
    const line=source.slice(0,position-1).split('\n').length
    console.error('Exact staff proposal source line:',line)
  }
  process.exitCode=1
} finally {await db.end({timeout:1})}
VERIFY_NATIVE_STORAGE_AND_PROPOSAL
else
  (
    cd "$work"
    "$cli" status -o env >"$tmp/connection.env" 2>"$tmp/status.log"
  )
  echo 'Pinned local provider images:'
  docker inspect --format '{{.Config.Image}} {{.Image}}' supabase_auth_arnite_auth_ci supabase_db_arnite_auth_ci supabase_rest_arnite_auth_ci
fi
ARNITE_PROVIDER_NATIVE_RUNTIME="$native" ARNITE_LOCAL_PROVIDER_ENV="$tmp/connection.env" node --test tests/integration/provider-general-native.test.mjs
