import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'

const source = 'http://127.0.0.1:54321'
const dbContainer = 'supabase_db_arnite_auth_ci'
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function readIsolatedEnv() {
  const path = process.env.ARNITE_LOCAL_PROVIDER_ENV
  assert.ok(typeof path === 'string' && path.startsWith(process.env.RUNNER_TEMP + '/arnite-provider-isolated/'),
    'Use the dedicated temporary runner environment')
  const lines = readFileSync(path,'utf8').split(/\r?\n/)
  const read = key => {
    const entry = lines.find(line=>line.startsWith(key+'='))
    return (entry?.slice(key.length+1) || '').replace(/^"(.*)"$/u,'$1').replace(/^'(.*)'$/u,'$1')
  }
  const api = read('API_URL')
  assert.ok(api===source || api==='http://localhost:54321','Expect only the disposable loopback API')
  if(process.env.ARNITE_PROVIDER_NATIVE_RUNTIME==='true') {
    const dbUrl=new URL(read('DB_URL'))
    assert.ok(['postgres:','postgresql:'].includes(dbUrl.protocol)&&['127.0.0.1','localhost'].includes(dbUrl.hostname)&&dbUrl.port==='54322'&&dbUrl.pathname==='/postgres'&&dbUrl.username==='postgres'&&dbUrl.password==='postgres'&&!dbUrl.search&&!dbUrl.hash,'Expect only the disposable native loopback DB')
  }
  const anon = read('ANON_KEY') || read('PUBLISHABLE_KEY')
  const admin = read('SERVICE_ROLE_KEY') || read('SECRET_KEY')
  assert.ok(Boolean(anon && admin && anon!==admin),'Local API and Admin credentials are present')
  return { anon, admin }
}

function loopbackFetch(input, init) {
  const target = input instanceof Request ? input.url : String(input)
  const url = new URL(target)
  assert.ok(url.origin===source && !url.username && !url.password,'Provider calls must stay on the fixed loopback origin')
  return fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(5500)})
}

function sessionClient(key, accessToken) {
  return createClient(source,key,{
    auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    global:{ fetch:loopbackFetch, headers:accessToken ? {Authorization:'Bearer '+accessToken} : {} },
  })
}

function sql(statement, label) {
  // Only the exact disposable provider. Never accept a hosted URL. Child output
  // is discarded because database diagnostics can contain fixture token material.
  let r
  if(process.env.ARNITE_PROVIDER_NATIVE_RUNTIME==='true') {
    readIsolatedEnv() // re-validate both loopback endpoints before every SQL call
    const nativeSql=`import postgres from 'postgres'; import {readFileSync} from 'node:fs'; const db=postgres({host:'127.0.0.1',port:54322,database:'postgres',username:'postgres',password:'postgres',ssl:false,prepare:false,max:1,connect_timeout:3,onnotice:()=>{}}); try { await db.unsafe(readFileSync(0,'utf8'),[],{simple:true}) } finally { await db.end({timeout:1}) }`
    r=spawnSync(process.execPath,['--input-type=module','-e',nativeSql],{input:statement,stdio:['pipe','ignore','ignore'],timeout:12000,env:{PATH:process.env.PATH,NODE_ENV:'test'}})
  } else r=spawnSync('docker',['exec','-i',dbContainer,'psql','--no-psqlrc','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],{input:statement,stdio:['pipe','ignore','ignore'],timeout:12000})
  assert.equal(r.status,0,label)
}

function otp(secret) {
  // Native RFC 6238 over the Auth-issued test-only, in-memory TOTP seed.
  const normalized = typeof secret==='string' ? secret.toUpperCase().replace(/=+$/u,'') : ''
  assert.ok(normalized.length >= 16 && /^[A-Z2-7]+$/.test(normalized),'GoTrue returned a valid test authenticator seed')
  let value=0, bits=0
  const decoded=[]
  for (const c of normalized) {
    value=(value<<5)|base32.indexOf(c); bits+=5
    if (bits>=8) { bits-=8; decoded.push((value>>bits)&255) }
  }
  const counter=Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)))
  const hash=createHmac('sha1',Buffer.from(decoded)).update(counter).digest()
  const offset=hash[hash.length-1]&15
  return String((hash.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0')
}

function staticResult(result, label) {
  const kind = result?.error?.code
  const diagnostic = typeof kind==='string' && /^[a-zA-Z0-9_]{1,80}$/.test(kind) ? ` (${kind})` : ''
  assert.ok(!result?.error,label+diagnostic)
  return result.data
}

async function enrollAndVerify(client) {
  const factor=staticResult(await client.auth.mfa.enroll({factorType:'totp',issuer:'Arnite local provider test'}), 'Enroll disposable factor')
  assert.ok(uuid.test(factor?.id ?? ''),'GoTrue returned a disposable factor ID')
  const remaining = 30000 - Date.now()%30000
  if (remaining < 2500) await sleep(remaining + 100)
  const code=otp(factor.totp?.secret)
  staticResult(await client.auth.mfa.challengeAndVerify({factorId:factor.id,code}), 'Verify disposable factor')
  const current=staticResult(await client.auth.getSession(), 'Read local verified session')?.session
  assert.ok(Boolean(current?.access_token),'A verified access token was returned')
  const claims=staticResult(await client.auth.getClaims(current.access_token), 'Verify local GoTrue access claims')?.claims
  assert.ok(claims?.aal==='aal2' && claims.amr?.some(entry=>entry.method==='totp' && typeof entry.timestamp==='number'),
    'GoTrue really signed an AAL2 session with timestamped TOTP proof')
  return { id:factor.id, session:current }
}

async function signIn(client, account) {
  const data=staticResult(await client.auth.signInWithPassword({email:account.email,password:account.password}),
    'First-party password sign-in for a disposable account')
  assert.ok(Boolean(data?.session?.access_token && data.session.refresh_token),'GoTrue returned the local password session')
  return data.session
}

async function makeAccount(admin, alias) {
  const account = { email:/^fake[123]$/.test(alias)?alias+'@arnite-canary.invalid':'arnite-'+alias+'-'+randomBytes(5).toString('hex')+'@example.test',
    password:'Only-Fixture-42!'+randomBytes(15).toString('hex') }
  const created=staticResult(await admin.auth.admin.createUser({...account,email_confirm:true}), 'Create confirmed local fixture account')
  assert.ok(uuid.test(created?.user?.id ?? ''),'GoTrue returned a fixture account ID')
  return {...account,id:created.user.id}
}

test('native signed readiness, page grant, expired sessions and rollback',{timeout:240000},async()=>{
 const keys=readIsolatedEnv(),service=sessionClient(keys.admin),fixtures=[]
 for(const role of ['owner','co_owner','managing_director','admin','moderator','viewer','commenter']){
  const account=await makeAccount(service,role.replace('_','-')),client=sessionClient(keys.anon)
  const low=await signIn(client,account),high=(await enrollAndVerify(client)).session
  fixtures.push({account,role,low,high})
 }
 // Disposable role/config fixtures only. Exact guard functions; native provider Auth and REST.
 sql(`alter table public.arnite_profiles drop constraint arnite_profiles_role_check;
 alter table public.arnite_profiles add constraint arnite_profiles_role_check check(role in ('owner','co_owner','managing_director','admin','writer','moderator','commenter','viewer'));
 create table arnite_private.coowner_config(singleton boolean,enabled boolean);
 create table arnite_private.managing_director_config(singleton boolean,enabled boolean);
 create table arnite_private.canary_phase1_targets(account_id uuid);
 create table arnite_private.canary_phase2_state(account_id uuid,status text,expires_at timestamptz);
 insert into arnite_private.coowner_config values(true,true);
 insert into arnite_private.managing_director_config values(true,true);
 `+fixtures.map(f=>`update public.arnite_profiles set role='${f.role}' where id='${f.account.id}';insert into public.arnite_account_acknowledgments(user_id,policy_version) values('${f.account.id}','2026-12-14') on conflict do nothing;`).join('\n'),'Prepare disposable role fixtures')
 sql("CREATE OR REPLACE FUNCTION arnite_private.account_policy_allows_access()\n RETURNS boolean\n LANGUAGE sql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\n  select (select auth.uid()) is not null and exists (\n    select 1 from arnite_private.account_policy_config c\n    where not c.enforce_account_access or exists (\n      select 1 from public.arnite_account_acknowledgments a\n      where a.user_id = (select auth.uid()) and a.policy_version = c.current_version\n    )\n  );\n$function$;\nCREATE OR REPLACE FUNCTION arnite_private.canary_phase2_access()\n RETURNS boolean\n LANGUAGE plpgsql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\ndeclare actor uuid:=auth.uid(); rec arnite_private.canary_phase2_state%rowtype; claims jsonb:=auth.jwt(); sid text:=claims->>'session_id';\nbegin\n if actor is null or not exists(select 1 from arnite_private.canary_phase1_targets where account_id=actor) then return true; end if;\n select * into rec from arnite_private.canary_phase2_state where account_id=actor;\n if not found then return true; end if;\n if rec.status in ('pending_restrict','banned','pending_clear') or (rec.status='suspended' and rec.expires_at>statement_timestamp()) then return false; end if;\n if claims->>'sub' is distinct from actor::text or claims->>'role' is distinct from 'authenticated'\n   or claims->>'is_anonymous'='true' or claims->>'client_id' is not null\n   or sid is null or sid !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return false; end if;\n return exists(select 1 from auth.sessions s join auth.users u on u.id=s.user_id where s.id=sid::uuid and s.user_id=actor\n    and (s.not_after is null or s.not_after>statement_timestamp()) and u.email_confirmed_at is not null and u.deleted_at is null\n    and (u.banned_until is null or u.banned_until<=statement_timestamp()));\nend;\n$function$;\nCREATE OR REPLACE FUNCTION arnite_private.coowner_live_proof(actor uuid, fresh boolean)\n RETURNS boolean\n LANGUAGE plpgsql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\ndeclare claims jsonb:=auth.jwt(); sid text:=claims->>'session_id'; proof bigint;\n  now_seconds bigint:=floor(extract(epoch from statement_timestamp()))::bigint;\nbegin\n  if actor is null or actor is distinct from auth.uid() or claims->>'sub' is distinct from actor::text\n      or claims->>'role' is distinct from 'authenticated' or claims->>'aal' is distinct from 'aal2'\n      or claims->>'is_anonymous' is distinct from 'false' or claims->>'client_id' is not null\n      or sid is null or sid !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then return false; end if;\n  if fresh then\n    select max(case when jsonb_typeof(e.value->'timestamp')='number'\n      and e.value->>'timestamp' ~ '^[0-9]{1,10}$' then (e.value->>'timestamp')::bigint end) into proof\n    from jsonb_array_elements(case when jsonb_typeof(claims->'amr')='array' then claims->'amr' else '[]'::jsonb end) e\n    where e.value->>'method'='totp';\n    if proof is null or proof<now_seconds-300 or proof>now_seconds+10 then return false; end if;\n  end if;\n  return exists(select 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id\n    join auth.users u on u.id=s.user_id join public.arnite_profiles p on p.id=u.id and p.email=u.email\n    where s.id=sid::uuid and s.user_id=actor and s.aal::text='aal2'\n    and s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp()) and f.status::text='verified' and f.factor_type::text='totp'\n    and u.deleted_at is null and u.is_anonymous is false\n    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=statement_timestamp()));\nend $function$;\nCREATE OR REPLACE FUNCTION arnite_private.coowner_access()\n RETURNS boolean\n LANGUAGE sql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\n select exists(select 1 from arnite_private.coowner_config c,public.arnite_profiles p\n   where c.singleton and c.enabled and p.id=auth.uid() and p.role='co_owner')\n   and arnite_private.account_policy_allows_access() and arnite_private.coowner_live_proof(auth.uid(),false)\n$function$;\nCREATE OR REPLACE FUNCTION arnite_private.managing_director_access()\n RETURNS boolean\n LANGUAGE sql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\n select exists(select 1 from arnite_private.managing_director_config c,public.arnite_profiles p\n   where c.singleton and c.enabled and p.id=auth.uid() and p.role='managing_director')\n   and arnite_private.account_policy_allows_access() and arnite_private.coowner_live_proof(auth.uid(),false)\n$function$;",'Install exact directory guard definitions in disposable provider')
 const invoke=async(s,name,args={})=>{const r=await loopbackFetch(source+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:keys.anon,Authorization:'Bearer '+s.access_token,'content-type':'application/json'},body:JSON.stringify(args)});return {ok:r.ok,data:await r.json().catch(()=>null)}}
 const ready=s=>invoke(s,'arnite_staff_directory_ready'),page=s=>invoke(s,'arnite_staff_directory_page',{role_filter:'all',sort_key:'newest',search_term:'',search_field:'auto',page_offset:0,page_limit:26})
 const [owner,co,md,admin,...lowRoles]=fixtures
 const install=file=>sql(readFileSync('supabase/proposals/'+file,'utf8')+"\nnotify pgrst,'reload schema';",'Install exact disposable '+file)
 const awaitOk=async(fn)=>{for(let i=0;i<15;i++){let r=await fn();if(r.ok)return r;await sleep(500)}assert.fail('Expected RPC unavailable after schema reload')}
 install('arnite_staff_directory_phase1_readiness.sql')
 assert.equal((await awaitOk(()=>ready(owner.high))).data,true)
 assert.equal((await page(owner.high)).ok,false)
 for(const f of [owner,co,md]){assert.equal((await ready(f.high)).data,true);assert.equal((await ready(f.low)).ok,false)}
 assert.equal((await ready(admin.high)).data,true)
 for(const f of lowRoles)assert.equal((await ready(f.high)).ok,false)
 install('arnite_staff_directory_phase2_page.sql')
 await awaitOk(()=>page(owner.high))
 const publicArgs={role_filter:'all',sort_key:'newest',search_term:'',search_field:'auto',page_offset:0,page_limit:26}
 assert.ok((await sessionClient(keys.anon).rpc('arnite_staff_directory_page',publicArgs)).error,'Anonymous page grant denied')
 assert.ok((await service.rpc('arnite_staff_directory_page',publicArgs)).error,'Service-role page grant denied')
 for(const f of [owner,co,md,admin]){
  const r=await page(f.high);assert.ok(r.ok);assert.equal(r.data.length,fixtures.length)
  assert.deepEqual(Object.keys(r.data[0]).sort(),['display_name','email','id','last_sign_in_at','role'])
  assert.ok(r.data.every(row=>fixtures.some(x=>x.account.id===row.id)))
 }
 for(const f of lowRoles)assert.equal((await page(f.high)).ok,false)
 for(const f of [owner,co,md])assert.equal((await page(f.low)).ok,false)
 sql(`update auth.sessions set not_after=now()-interval '1 minute' where user_id='${co.account.id}';`,'Expire only disposable Co-owner session')
 assert.equal((await page(co.high)).ok,false)
 install('arnite_staff_directory_page_revoke.sql')
 assert.equal((await page(owner.high)).ok,false)
 assert.equal((await ready(owner.high)).data,true)
})
