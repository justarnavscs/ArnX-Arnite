-- Review/apply only after the separate dormant avatar Drive provider schema and verified OAuth consent.
-- The single synthetic slot is seeded explicitly by the operator, never by website/runtime.
begin;
create table arnite_private.avatar_drive_proof_slot(
 singleton boolean primary key default true check(singleton),
 object_id uuid not null unique,
 expires_at timestamptz not null,
 lease_id uuid,
 lease_until timestamptz,
 check((lease_id is null)=(lease_until is null)),
 drive_id text unique check(drive_id ~ '^[A-Za-z0-9_-]{10,200}$'),
 parent_id text check(parent_id ~ '^[A-Za-z0-9_-]{10,200}$'),
 bytes integer check(bytes between 20 and 50000),
 digest text check(digest ~ '^[a-f0-9]{64}$'),
 phase text not null default 'unallocated' check(phase in ('unallocated','allocated','started','stored','deleted')),
 check((drive_id is null and parent_id is null and bytes is null and digest is null and phase in ('unallocated','deleted')) or
       (drive_id is not null and parent_id is not null and bytes is not null and digest is not null and phase<>'unallocated'))
);
alter table arnite_private.avatar_drive_proof_slot enable row level security;
revoke all on arnite_private.avatar_drive_proof_slot from public,anon,authenticated,service_role;
create function arnite_private.avatar_drive_proof_step(object_arg uuid,lease_arg uuid,op text,file_arg text,parent_arg text,bytes_arg integer,digest_arg text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s arnite_private.avatar_drive_proof_slot; c arnite_private.avatar_drive_config;
begin
 select * into c from arnite_private.avatar_drive_config where singleton for share;
 if not found or c.enabled then raise insufficient_privilege; end if; -- proof only while real writes off
 select * into s from arnite_private.avatar_drive_proof_slot where singleton and object_id=object_arg for update;
 if not found or s.expires_at+interval '24 hours'<=statement_timestamp() then raise insufficient_privilege;end if;
 if lease_arg is null then raise insufficient_privilege;end if;
 if op='claim' then
   if s.lease_id is not null or s.phase<>'unallocated' or s.expires_at<=statement_timestamp()
      or s.expires_at>statement_timestamp()+interval '20 minutes' then raise insufficient_privilege;end if;
   update arnite_private.avatar_drive_proof_slot set lease_id=lease_arg,lease_until=s.expires_at where singleton returning * into s;
   op:='lookup';
 elsif op='reclaim' then
   if s.lease_id is null or s.lease_until>statement_timestamp() then raise insufficient_privilege;end if;
   update arnite_private.avatar_drive_proof_slot set lease_id=lease_arg,lease_until=least(s.expires_at+interval '24 hours',statement_timestamp()+interval '20 minutes') where singleton returning * into s;
   op:='lookup';
 elsif s.lease_id is distinct from lease_arg or s.lease_until<=statement_timestamp() then raise insufficient_privilege;
 end if;
 if exists(select 1 from arnite_private.avatar_files where object_id=object_arg) then raise insufficient_privilege;end if;
 if op in ('reserve','started','stored') and (s.expires_at<=statement_timestamp() or s.expires_at>statement_timestamp()+interval '20 minutes') then raise insufficient_privilege;end if;
 if s.parent_id is not null and s.parent_id is distinct from c.folder_id then raise insufficient_privilege;end if;
 if op='reserve' then
  if s.phase<>'unallocated' or parent_arg is distinct from c.folder_id or file_arg is null or bytes_arg is null or digest_arg is null then raise insufficient_privilege;end if;
  update arnite_private.avatar_drive_proof_slot set drive_id=file_arg,parent_id=parent_arg,bytes=bytes_arg,digest=digest_arg,phase='allocated' where singleton returning * into s;
 elsif op in ('started','stored','deleted') then
  if file_arg is null or s.drive_id is distinct from file_arg or
    (op='started' and s.phase not in ('allocated','started')) or
    (op='stored' and s.phase not in ('started','stored')) or
    (op='deleted' and s.phase not in ('started','stored','deleted')) then raise insufficient_privilege;end if;
  update arnite_private.avatar_drive_proof_slot set phase=op where singleton returning * into s;
 elsif op='never' then
  if s.phase not in ('unallocated','allocated','deleted') then raise insufficient_privilege;end if;
  update arnite_private.avatar_drive_proof_slot set phase='deleted' where singleton returning * into s;
 elsif op='lookup' then null;
 else raise insufficient_privilege;
 end if;
 return jsonb_build_object('provider','drive','object',s.object_id,'fileId',s.drive_id,'parentId',s.parent_id,'bytes',s.bytes,'hash',s.digest,'phase',s.phase);
end $$;
revoke all on function arnite_private.avatar_drive_proof_step(uuid,uuid,text,text,text,integer,text) from public,anon,authenticated,service_role;
create role arnite_avatar_drive_proof nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
alter role arnite_avatar_drive_proof set statement_timeout='3500ms';
alter role arnite_avatar_drive_proof set lock_timeout='2s';
alter role arnite_avatar_drive_proof set search_path='';
grant usage on schema arnite_private to arnite_avatar_drive_proof;
grant execute on function arnite_private.avatar_drive_proof_step(uuid,uuid,text,text,text,integer,text) to arnite_avatar_drive_proof;
grant execute on function arnite_private.avatar_drive_vault_read(text,text) to arnite_avatar_drive_proof;
commit;
