import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import postgres from 'postgres'

const sqlFile=name=>readFileSync(new URL('../../docs/rollouts/'+name,import.meta.url),'utf8')
const one='00000000-0000-4000-8000-000000000001',two='00000000-0000-4000-8000-000000000002'
const sid1='10000000-0000-4000-8000-000000000001',sid2='10000000-0000-4000-8000-000000000002',lease='20000000-0000-4000-8000-000000000001'
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
// No URL/env resolution. Exactly one disposable localhost cluster on the dedicated runner.
function connect(name){
 if(process.env.GITHUB_ACTIONS!=='true'||process.env.ARNITE_CAPACITY_NATIVE_FIXTURE!=='true')throw Error('Native fixture must use its isolated runner cluster')
 return postgres({host:'127.0.0.1',port:55439,database:'arnite_avatar_capacity_fixture',username:'arnite_capacity_fixture',
  ssl:false,max:1,prepare:false,connect_timeout:3,idle_timeout:0,
  connection:{application_name:name,statement_timeout:'10000',lock_timeout:'8000'}})
}
const op=async(sql,actor,session,action,candidate=null)=>(await sql.unsafe('select public.arnite_avatar_operation($1,$2,$3,$4) obj',[actor,session,action,candidate]))[0].obj
const cleanup=async(sql,action,candidate,claim)=>(await sql.unsafe('select public.arnite_avatar_cleanup($1,$2,$3) obj',[action,candidate,claim])).map(row=>row.obj)
const aggregate=async sql=>{
 const [r]=await sql.unsafe("select count(distinct owner_id) filter(where state in ('ready','pending'))::int active, coalesce(sum(storage_reserved_bytes),0)::bigint bytes,count(*)::int refs from arnite_private.avatar_files")
 return {active:r.active,bytes:Number(r.bytes),refs:r.refs}
}
async function waitForBlocking(admin,blocker,waiting){
 for(let n=0;n<50;n++){
  const [r]=await admin.unsafe('select $1::integer=any(pg_blocking_pids($2::integer)) blocked',[blocker,waiting])
  if(r.blocked)return
  await delay(50)
 }
 assert.fail('Independent worker sessions did not exhibit actual lock contention')
}
async function raceAtBoundary(admin,a,b,pidA,pidB){
 const firstReady=deferred(),allowCommit=deferred()
 const first=a.begin(async tx=>{
  const result=await op(tx,one,sid1,'start');firstReady.resolve(result)
  await allowCommit.promise
  return result
 })
 first.catch(firstReady.reject)
 try{
  const ticket=await firstReady.promise
  assert.equal(ticket.reservedBytes,500000)
  const competing=op(b,two,sid2,'start').then(value=>({value}),error=>({code:error.code,message:error.message}))
  try{await waitForBlocking(admin,pidA,pidB)}finally{allowCommit.resolve()}
  assert.deepEqual(await first,ticket)
  assert.deepEqual(await competing,{code:'PT429',message:'Photo capacity reached'})
  return ticket
 }finally{allowCommit.resolve();await first.catch(()=>{})}
}

test('native concurrent worker sessions serialize active-account and byte caps, including uncommitted cleanup',async()=>{
 const admin=connect('avatar-capacity-admin'),a=connect('avatar-capacity-worker-a'),b=connect('avatar-capacity-worker-b')
 try{
  const [info]=await admin.unsafe("select current_database() db,current_user as role,host(inet_server_addr()) as addr,inet_server_port() port,current_setting('server_version_num')::int as version,to_regclass('public.arnite_profiles') is null empty")
  assert.equal(info.db,'arnite_avatar_capacity_fixture');assert.equal(info.role,'arnite_capacity_fixture')
  assert.equal(info.addr,'127.0.0.1');assert.equal(info.port,55439);assert.ok(info.version>=160000&&info.version<170000);assert.equal(info.empty,true)
  await admin.unsafe(`create role anon;create role authenticated;create role service_role;
    create schema auth;create schema arnite_private;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);
    create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz,oauth_client_id uuid);
    create table public.arnite_profiles(id uuid primary key,email text);
    create table public.arnite_account_acknowledgments(user_id uuid,policy_version text);
    create table arnite_private.account_policy_config(current_version text);
    insert into arnite_private.account_policy_config values('fixture');
    create table arnite_private.general_moderation_targets(account_id uuid,status text,expires_at timestamptz);
    create table arnite_private.write_limits(user_id uuid,action text,window_start timestamptz,request_count integer,primary key(user_id,action));`).simple()
  for(const name of ['arnite-avatar-storage.sql','arnite-avatar-budget-v2.sql','arnite-avatar-worker-role.sql'])await admin.unsafe(sqlFile(name)).simple()
  for(const [actor,sid] of [[one,sid1],[two,sid2]]){
   await admin.unsafe('insert into public.arnite_profiles values($1,$2)',[actor,actor+'@fixture.test'])
   await admin.unsafe('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[actor,actor+'@fixture.test'])
   await admin.unsafe('insert into auth.sessions(id,user_id) values($1,$2)',[sid,actor])
   await admin.unsafe("insert into public.arnite_account_acknowledgments values($1,'fixture')",[actor])
  }
  await admin.unsafe("insert into public.arnite_profiles(id) select md5('native-synthetic-owner-'||g)::uuid from generate_series(1,1799) g;insert into arnite_private.avatar_files(owner_id,state) select id,'ready' from public.arnite_profiles where email is null").simple()
  const acl=async()=>(await admin.unsafe("select proacl::text acl,proowner,prosecdef,proconfig from pg_proc where oid='public.arnite_avatar_operation(uuid,uuid,text,uuid)'::regprocedure"))[0]
  const before=await acl()
  await admin.unsafe(sqlFile('arnite-avatar-capacity-v3.sql')).simple()
  assert.deepEqual(await acl(),before);assert.deepEqual(await aggregate(admin),{active:1799,bytes:89950000,refs:1799})
  for(const worker of [a,b]){
   await worker.unsafe('set session authorization arnite_avatar_worker')
   const [identity]=await worker.unsafe('select current_user as actor,session_user as session')
   assert.deepEqual({...identity},{actor:'arnite_avatar_worker',session:'arnite_avatar_worker'})
   for(const table of ['auth.users','public.arnite_profiles','arnite_private.avatar_files'])
    await assert.rejects(worker.unsafe('select 1 from '+table+' where false'),{code:'42501'})
  }
  const [{pid:pidA}]=await a.unsafe('select pg_backend_pid() pid'),[{pid:pidB}]=await b.unsafe('select pg_backend_pid() pid')
  assert.notEqual(pidA,pidB)
  const first=await raceAtBoundary(admin,a,b,pidA,pidB)
  assert.deepEqual(await aggregate(admin),{active:1800,bytes:90450000,refs:1800})
  assert.equal((await op(a,one,sid1,'finish',first.object)).previous,null)
  const replacement=await op(a,one,sid1,'start')
  assert.equal((await op(a,one,sid1,'finish',replacement.object)).previous,first.object)
  assert.equal((await aggregate(admin)).active,1800)
  // Reset only the disposable synthetic ledger to model the byte boundary, including retired rows.
  await admin.unsafe('delete from arnite_private.avatar_files')
  await admin.unsafe("insert into arnite_private.avatar_files(state,cleanup_after,storage_reserved_bytes) select 'retired',now()-interval '1 hour',500000 from generate_series(1,1799)")
  assert.deepEqual(await aggregate(admin),{active:0,bytes:899500000,refs:1799})
  const last=await raceAtBoundary(admin,a,b,pidA,pidB)
  assert.deepEqual(await aggregate(admin),{active:1,bytes:900000000,refs:1800})
  await op(a,one,sid1,'cancel',last.object)
  assert.deepEqual(await aggregate(admin),{active:0,bytes:900000000,refs:1800})
  await admin.unsafe("update arnite_private.avatar_files set cleanup_after=now()-interval '1 hour' where object_id=$1",[last.object])
  assert.deepEqual(await cleanup(a,'claim',last.object,lease),[last.object])
  // Cleanup acknowledgment does not lower external-storage reservation until commit.
  const deletionStarted=deferred(),commitDeletion=deferred()
  const deletion=a.begin(async tx=>{
   const rows=await cleanup(tx,'ack',last.object,lease)
   assert.deepEqual(rows,[last.object]);deletionStarted.resolve()
   await commitDeletion.promise
  })
  deletion.catch(deletionStarted.reject)
  try{
   await deletionStarted.promise
   assert.equal((await aggregate(admin)).bytes,900000000)
   await assert.rejects(op(b,two,sid2,'start'),{code:'PT429',message:'Photo capacity reached'})
  }finally{commitDeletion.resolve();await deletion}
  assert.equal((await aggregate(admin)).bytes,899500000)
  const admitted=await op(b,two,sid2,'start')
  assert.equal(admitted.reservedBytes,500000)
  assert.deepEqual(await aggregate(admin),{active:1,bytes:900000000,refs:1800})
 }finally{await Promise.all([admin.end({timeout:1}),a.end({timeout:1}),b.end({timeout:1})])}
})
