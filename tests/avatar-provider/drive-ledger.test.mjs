import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {PGlite} from '@electric-sql/pglite'
test('isolated Drive photo ledger preserves legacy provider, pins reservation and prevents unconfirmed cleanup',async()=>{
 const db=new PGlite()
 const old='00000000-0000-4000-8000-000000000001',obj='00000000-0000-4000-8000-000000000002',actor='00000000-0000-4000-8000-000000000003',session='00000000-0000-4000-8000-000000000004',claim='00000000-0000-4000-8000-000000000005'
 const root='synthetic-root-id',parent='synthetic-photos-id',file='synthetic-generated-file-id',digest='a'.repeat(64)
 try{
  await db.exec(`create schema arnite_private;create schema auth;
create role anon;create role authenticated;create role service_role;
create table public.arnite_profiles(id uuid primary key,role text,email text);
create table auth.users(id uuid primary key,email text,deleted_at timestamptz,is_anonymous boolean,email_confirmed_at timestamptz,banned_until timestamptz);
create table arnite_private.coowner_config(singleton boolean primary key,creator uuid);
create table arnite_private.drive_oauth_vault(owner_id uuid,subject text,key_version int,refresh_ciphertext text);
create table arnite_private.avatar_files(object_id uuid primary key,owner_id uuid,writer_session uuid,state text,cleanup_claim uuid,cleanup_claim_until timestamptz);
insert into public.arnite_profiles values('${actor}','owner','synthetic@example.invalid');
insert into auth.users values('${actor}','synthetic@example.invalid',null,false,statement_timestamp(),null);
insert into arnite_private.coowner_config values(true,'${actor}');
insert into arnite_private.drive_oauth_vault values('${actor}','123456789',1,'synthetic-ciphertext');
insert into arnite_private.avatar_files values('${old}','${actor}',null,'ready',null,null);
create function public.arnite_avatar_operation(actor uuid,browser_session uuid,operation text,candidate uuid) returns jsonb
 language plpgsql security definer set search_path='' as $$
 begin if actor<>'${actor}'::uuid or browser_session<>'${session}'::uuid then raise insufficient_privilege;end if;
 if operation='start' then insert into arnite_private.avatar_files values('${obj}',actor,browser_session,'pending',null,null);return jsonb_build_object('object','${obj}');
 elsif operation='finish' then update arnite_private.avatar_files set state='retired' where state='ready';update arnite_private.avatar_files set state='ready',writer_session=null where object_id=candidate;return jsonb_build_object('object',candidate);
 else return jsonb_build_object('object',null);end if;end $$;
create function public.arnite_avatar_cleanup(text,uuid,uuid) returns setof uuid language sql as $$select null::uuid where false$$;
revoke all on function public.arnite_avatar_operation(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
revoke all on function public.arnite_avatar_cleanup(text,uuid,uuid) from public,anon,authenticated,service_role;`)
  await db.exec(await readFile(new URL('../../supabase/proposals/arnite_avatar_drive_primary.sql',import.meta.url),'utf8'))
  const role=(await db.query("select rolcanlogin,rolbypassrls from pg_roles where rolname='arnite_avatar_drive_worker'")).rows[0];assert.deepEqual(role,{rolcanlogin:false,rolbypassrls:false})
  const acl=(await db.query("select has_table_privilege('arnite_avatar_drive_worker','arnite_private.avatar_drive_objects','SELECT') direct,has_function_privilege('arnite_avatar_drive_worker','arnite_private.avatar_drive_vault_read(text,text)','EXECUTE') allowed,has_function_privilege('authenticated','arnite_private.avatar_drive_vault_read(text,text)','EXECUTE') prohibited")).rows[0]
  assert.deepEqual(acl,{direct:false,allowed:true,prohibited:false})
  const op=(verb,candidate=null)=>db.query('select arnite_private.avatar_drive_operation($1,$2,$3,$4) as obj',[actor,session,verb,candidate])
  const ref=(object,verb)=>db.query('select arnite_private.avatar_drive_ref($1,$2) as obj',[object,verb])
  const reserve=(p=parent)=>db.query('select arnite_private.avatar_drive_reserve($1,$2,$3,$4,$5) as obj',[obj,file,p,1234,digest])
  const transition=verb=>db.query('select arnite_private.avatar_drive_transition($1,$2,$3)',[obj,file,verb])
  await assert.rejects(op('start'))
  await db.query('insert into arnite_private.avatar_drive_config values(true,true,$1,$2,$3,$4)',[root,parent,actor,'123456789'])
  await db.exec('set role arnite_avatar_drive_worker')
  assert.equal((await ref(old,'read')).rows[0].obj.provider,'blob')
  assert.equal((await db.query('select * from arnite_private.avatar_drive_vault_read($1,$2)',[root,parent])).rows.length,1)
  assert.equal((await op('start')).rows[0].obj.object,obj)
  assert.equal((await ref(obj,'put')).rows[0].obj.provider,'drive')
  await assert.rejects(reserve('other-parent-id'))
  assert.equal((await reserve()).rows[0].obj.phase,'allocated')
  await assert.rejects(op('finish',obj))
  await transition('started');await transition('stored')
  await op('finish',obj)
  assert.equal((await ref(obj,'read')).rows[0].obj.phase,'stored')
  await assert.rejects(transition('deleted'))
  await db.exec('reset role')
  await assert.rejects(db.query("update arnite_private.avatar_files set storage_provider='blob' where object_id=$1",[obj]))
  await assert.rejects(db.query("update arnite_private.avatar_files set storage_provider='drive' where object_id=$1",[old]))
  await assert.rejects(db.query('delete from arnite_private.avatar_files where object_id=$1',[obj]))
  await db.query("update arnite_private.avatar_files set state='retired',cleanup_claim=$1,cleanup_claim_until=statement_timestamp()+interval '2 minutes' where object_id=$2",[claim,obj])
  await db.exec('set role arnite_avatar_drive_worker')
  await transition('deleted');assert.equal((await ref(obj,'remove')).rows[0].obj.phase,'deleted')
  await db.exec('reset role')
  await db.query('delete from arnite_private.avatar_files where object_id=$1',[obj])
  assert.equal((await db.query('select * from arnite_private.avatar_drive_objects')).rows.length,0)
  assert.equal((await db.query("select storage_provider from arnite_private.avatar_files where object_id=$1",[old])).rows[0].storage_provider,'blob')
 }finally{await db.close()}
})
