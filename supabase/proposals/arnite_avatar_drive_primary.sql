-- Isolated Drive-photo provider proposal, never apply to production without exact review.
-- Requires current avatar ledger and dormant Drive OAuth custody; no live role/flags.
begin;
alter table arnite_private.avatar_files add column storage_provider text not null default 'blob'
 check(storage_provider in ('blob','drive'));
-- Existing rows keep explicit Blob provenance. No photo is moved or deleted by this DDL.
create table arnite_private.avatar_drive_config (
 singleton boolean primary key default true check(singleton), enabled boolean not null default false,
 root_id text not null check(root_id ~ '^[A-Za-z0-9_-]{10,200}$'),
 folder_id text not null check(folder_id ~ '^[A-Za-z0-9_-]{10,200}$' and folder_id<>root_id),
 owner_id uuid not null, subject text not null check(subject ~ '^[0-9]{1,128}$')
);
create table arnite_private.avatar_drive_objects(
 object_id uuid primary key references arnite_private.avatar_files(object_id) on delete restrict,
 drive_id text not null unique check(drive_id ~ '^[A-Za-z0-9_-]{10,200}$'),
 parent_id text not null check(parent_id ~ '^[A-Za-z0-9_-]{10,200}$'),
 bytes integer not null check(bytes between 20 and 50000),
 digest text not null check(digest ~ '^[a-f0-9]{64}$'),
 phase text not null check(phase in ('allocated','started','stored','deleted'))
);
alter table arnite_private.avatar_drive_config enable row level security;
alter table arnite_private.avatar_drive_objects enable row level security;
revoke all on arnite_private.avatar_drive_config,arnite_private.avatar_drive_objects from public,anon,authenticated,service_role;

-- Provider attribution cannot be switched back. Existing marked Blob rows remain unchanged;
-- only a valid newly reserved pending row may acquire Drive provenance.
create function arnite_private.avatar_drive_provider_guard() returns trigger
language plpgsql set search_path='' as $$
begin
 if old.storage_provider is distinct from new.storage_provider and
  not (old.storage_provider='blob' and new.storage_provider='drive' and old.state='pending'
   and new.state='pending' and old.object_id=new.object_id and old.writer_session is not null
   and old.writer_session=new.writer_session) then raise insufficient_privilege;end if;
 return new;
end $$;
create trigger avatar_drive_provider_guard before update of storage_provider on arnite_private.avatar_files
 for each row execute function arnite_private.avatar_drive_provider_guard();
revoke all on function arnite_private.avatar_drive_provider_guard() from public,anon,authenticated,service_role;

-- Retire mapping only after exact Drive deletion confirmation. A stale Blob cleaner cannot
-- release a Drive mapping or its reserved capacity. No provider writes before reservation.
create function arnite_private.avatar_drive_delete_guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if old.storage_provider='drive' then
  if exists(select 1 from arnite_private.avatar_drive_objects d where d.object_id=old.object_id and d.phase<>'deleted')
  then raise insufficient_privilege; end if;
  delete from arnite_private.avatar_drive_objects d where d.object_id=old.object_id and d.phase='deleted';
 end if;
 return old;
end $$;
create trigger avatar_drive_delete_guard before delete on arnite_private.avatar_files
 for each row execute function arnite_private.avatar_drive_delete_guard();

-- Existing source Auth/role policy and upload/read budgets remain authoritative.
create function arnite_private.avatar_drive_operation(actor uuid,browser_session uuid,operation text,candidate uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; obj uuid;
begin
 if operation='start' then
  perform 1 from arnite_private.avatar_drive_config c where c.singleton and c.enabled for share;
  if not found then raise insufficient_privilege; end if;
 elsif operation='finish' then
  if not exists(select 1 from arnite_private.avatar_drive_objects d where d.object_id=candidate and d.phase='stored')
  then raise insufficient_privilege; end if;
 end if;
 result:=public.arnite_avatar_operation(actor,browser_session,operation,candidate);
 if operation='start' then
  obj:=(result->>'object')::uuid;
  update arnite_private.avatar_files f set storage_provider='drive' where f.object_id=obj and f.state='pending'
   and f.owner_id=actor and f.writer_session=browser_session and f.storage_provider='blob';
  if not found then raise insufficient_privilege; end if;
 end if;
 return result;
end $$;

create function arnite_private.avatar_drive_ref(object_arg uuid,action_arg text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare f arnite_private.avatar_files; d arnite_private.avatar_drive_objects;
begin
 select * into f from arnite_private.avatar_files where object_id=object_arg;
 if not found or action_arg is null or action_arg not in ('read','put','remove') or
  (action_arg='read' and (f.state<>'ready' or f.owner_id is null)) or
  (action_arg='put' and (f.state<>'pending' or f.storage_provider<>'drive' or f.owner_id is null)) or
  (action_arg='remove' and (f.cleanup_claim is null or f.cleanup_claim_until<=statement_timestamp()))
 then raise insufficient_privilege; end if;
 if f.storage_provider='blob' then return jsonb_build_object('object',f.object_id,'provider','blob');end if;
 select * into d from arnite_private.avatar_drive_objects where object_id=object_arg;
 if not found then
  if action_arg='read' then raise insufficient_privilege;end if;
  return jsonb_build_object('object',f.object_id,'provider','drive');
 end if;
 return jsonb_build_object('object',f.object_id,'provider','drive','fileId',d.drive_id,'parentId',d.parent_id,'bytes',d.bytes,'hash',d.digest,'phase',d.phase);
end $$;

create function arnite_private.avatar_drive_reserve(object_arg uuid,file_arg text,parent_arg text,bytes_arg integer,digest_arg text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c arnite_private.avatar_drive_config; r jsonb;
begin
 select * into c from arnite_private.avatar_drive_config where singleton for update;
 if not found or not c.enabled or c.folder_id is distinct from parent_arg then raise insufficient_privilege; end if;
 perform 1 from arnite_private.avatar_files f where f.object_id=object_arg and f.storage_provider='drive'
 and f.state='pending' and f.owner_id is not null for update;
 if not found then raise insufficient_privilege;end if;
 r:=arnite_private.avatar_drive_ref(object_arg,'put');
 if r->>'fileId' is not null then return r; end if;
 -- Independent hard ceiling; no user or log budget input. Existing 2,000-object operational cap remains.
 if (select coalesce(sum(d.bytes),0) from arnite_private.avatar_drive_objects d where d.phase<>'deleted')+bytes_arg>13000000000
 then raise sqlstate 'PT429';end if;
 insert into arnite_private.avatar_drive_objects values(object_arg,file_arg,parent_arg,bytes_arg,digest_arg,'allocated');
 return arnite_private.avatar_drive_ref(object_arg,'put');
end $$;

create function arnite_private.avatar_drive_transition(object_arg uuid,file_arg text,action_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare f arnite_private.avatar_files; d arnite_private.avatar_drive_objects; c arnite_private.avatar_drive_config;
begin
 select * into c from arnite_private.avatar_drive_config where singleton for update;
 if not found then raise insufficient_privilege;end if;
 select * into f from arnite_private.avatar_files where object_id=object_arg for update;
 if not found or f.storage_provider<>'drive' then raise insufficient_privilege;end if;
 select * into d from arnite_private.avatar_drive_objects where object_id=object_arg for update;
 if action_arg in ('started','stored') then
  if not c.enabled or d.object_id is null or c.folder_id is distinct from d.parent_id or f.state<>'pending' or d.drive_id is distinct from file_arg or
   (action_arg='started' and d.phase not in ('allocated','started')) or
   (action_arg='stored' and d.phase not in ('started','stored')) then raise insufficient_privilege;end if;
 elsif action_arg in ('deleted','never') then
  if f.cleanup_claim is null or f.cleanup_claim_until<=statement_timestamp() then raise insufficient_privilege;end if;
  if action_arg='never' then
   if d.object_id is null then return;end if;
   if d.phase not in ('allocated','deleted') then raise insufficient_privilege;end if;
   action_arg:='deleted';
  elsif d.object_id is null or c.folder_id is distinct from d.parent_id or d.drive_id is distinct from file_arg or d.phase not in ('started','stored','deleted') then raise insufficient_privilege;end if;
 else raise insufficient_privilege;
 end if;
 update arnite_private.avatar_drive_objects set phase=action_arg where object_id=object_arg;
end $$;

-- Only server worker can obtain one encrypted, pinned refresh envelope. No access-token persistence,
-- browser grants, or arbitrary lookups. Owner role/provider status checked on every call.
create function arnite_private.avatar_drive_vault_read(root_arg text,folder_arg text)
returns table(owner_id uuid,subject text,key_version integer,refresh_ciphertext text)
language sql stable security definer set search_path='' as $$
 select v.owner_id,v.subject,v.key_version,v.refresh_ciphertext
 from arnite_private.avatar_drive_config c join arnite_private.drive_oauth_vault v
 on v.owner_id=c.owner_id and v.subject=c.subject
 join arnite_private.coowner_config p on p.singleton and p.creator=c.owner_id
 join public.arnite_profiles pr on pr.id=p.creator and pr.role='owner'
 join auth.users u on u.id=pr.id and u.email=pr.email
 where c.singleton and c.root_id=root_arg and c.folder_id=folder_arg and u.deleted_at is null and u.email_confirmed_at is not null and not u.is_anonymous
 and (u.banned_until is null or u.banned_until<=statement_timestamp())
$$;
revoke all on function arnite_private.avatar_drive_delete_guard() from public,anon,authenticated,service_role;
revoke all on function arnite_private.avatar_drive_operation(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
revoke all on function arnite_private.avatar_drive_ref(uuid,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.avatar_drive_reserve(uuid,text,text,integer,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.avatar_drive_transition(uuid,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.avatar_drive_vault_read(text,text) from public,anon,authenticated,service_role;

create role arnite_avatar_drive_worker nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
alter role arnite_avatar_drive_worker set statement_timeout='3500ms';
alter role arnite_avatar_drive_worker set lock_timeout='2s';
alter role arnite_avatar_drive_worker set search_path='';
grant usage on schema arnite_private to arnite_avatar_drive_worker;
grant execute on function arnite_private.avatar_drive_operation(uuid,uuid,text,uuid) to arnite_avatar_drive_worker;
grant execute on function arnite_private.avatar_drive_ref(uuid,text) to arnite_avatar_drive_worker;
grant execute on function arnite_private.avatar_drive_reserve(uuid,text,text,integer,text) to arnite_avatar_drive_worker;
grant execute on function arnite_private.avatar_drive_transition(uuid,text,text) to arnite_avatar_drive_worker;
grant execute on function arnite_private.avatar_drive_vault_read(text,text) to arnite_avatar_drive_worker;
grant execute on function public.arnite_avatar_cleanup(text,uuid,uuid) to arnite_avatar_drive_worker;
-- No grant on private tables, original Blob operation, raw auth functions or OAuth enrollment.
commit;
