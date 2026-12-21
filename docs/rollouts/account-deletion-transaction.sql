-- Prototype only: do not ship as an automatic migration.
-- Load after account-deletion-cooldown.sql. The feature is inert by default.
begin;
alter table arnite_private.deleted_account_cooldown_config
  add column self_deletion_enabled boolean not null default false;

create table arnite_private.account_deletion_proofs (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null references auth.sessions(id) on delete cascade,
  verified_at timestamptz not null default pg_catalog.statement_timestamp()
);
create index account_deletion_proofs_user on arnite_private.account_deletion_proofs (user_id, verified_at);
alter table arnite_private.account_deletion_proofs enable row level security;
revoke all on arnite_private.account_deletion_proofs from public, anon, authenticated, service_role, supabase_auth_admin;

-- Reserved for first-party object stores and recovery workflows. Store no
-- object keys or reasons here. The separate reconciler owns the inventory.
create table arnite_private.account_deletion_holds (
  user_id uuid primary key references auth.users(id) on delete restrict
);
alter table arnite_private.account_deletion_holds enable row level security;
revoke all on arnite_private.account_deletion_holds from public, anon, authenticated, service_role, supabase_auth_admin;

create function arnite_private.lock_deletable_account(actor_id uuid, actor_session_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  profile_role text;
begin
  if not exists (
    select 1 from arnite_private.deleted_account_cooldown_config
    where singleton and enforcing and self_deletion_enabled for share
  ) then
    raise exception 'Account deletion unavailable' using errcode = '42501';
  end if;
  perform 1 from auth.users u
  where u.id = actor_id and u.email_confirmed_at is not null
    and u.deleted_at is null and (u.banned_until is null or u.banned_until <= pg_catalog.statement_timestamp())
  for update;
  if not found then raise exception 'Account deletion unavailable' using errcode = '42501'; end if;
  select p.role into profile_role from public.arnite_profiles p
  where p.id = actor_id for update;
  if not found or profile_role is null or profile_role not in ('commenter','viewer') then
    raise exception 'Account deletion unavailable' using errcode = '42501';
  end if;
  perform 1 from auth.sessions s where s.id = actor_session_id and s.user_id = actor_id
    and (s.not_after is null or s.not_after > pg_catalog.statement_timestamp()) for update;
  if not found then raise exception 'Account deletion unavailable' using errcode = '42501'; end if;
end;
$$;
revoke all on function arnite_private.lock_deletable_account(uuid,uuid)
  from public, anon, authenticated, service_role, supabase_auth_admin;

-- Invocation by the server adapter means it has just verified and consumed
-- the underlying challenge, bound to these verified request claims. Never
-- accept actor/session IDs, challenge verification or TTL from the browser.
create function public.arnite_issue_verified_deletion_proof(actor_id uuid, actor_session_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  proof_id uuid;
begin
  perform arnite_private.lock_deletable_account(actor_id, actor_session_id);
  -- Issuance floor: one outstanding verified proof per account and a
  -- five-minute safety cap. Separate rate limits are mandatory before send.
  delete from arnite_private.account_deletion_proofs p
    where p.user_id = actor_id and p.verified_at <= pg_catalog.statement_timestamp() - interval '5 minutes';
  insert into arnite_private.account_deletion_proofs (user_id,session_id)
    select actor_id,actor_session_id
    where not exists (select 1 from arnite_private.account_deletion_proofs p where p.user_id = actor_id)
    returning id into proof_id;
  if proof_id is null then raise exception 'Account deletion unavailable' using errcode = '42501'; end if;
  return proof_id;
end;
$$;
revoke all on function public.arnite_issue_verified_deletion_proof(uuid,uuid)
  from public, anon, authenticated, service_role, supabase_auth_admin;
grant execute on function public.arnite_issue_verified_deletion_proof(uuid,uuid) to service_role;

-- This RPC is service-only; it is not a browser route and takes actor/session
-- exclusively from server-verified signed claims. Authorize same-origin POST
-- separately. The database verifies that the proof matches both live rows.
create function public.arnite_finalize_self_deletion(actor_id uuid, actor_session_id uuid, proof_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform arnite_private.lock_deletable_account(actor_id, actor_session_id);
  if exists (select 1 from arnite_private.account_deletion_holds h where h.user_id=actor_id) then
    raise exception 'Account deletion unavailable' using errcode = '42501';
  end if;
  -- Supabase Storage requires an object-level deletion workflow before Auth
  -- erasure. owner and owner_id are both checked for migrated projects.
  if pg_catalog.to_regclass('storage.objects') is null
     or exists (select 1 from storage.objects o where o.owner = actor_id or o.owner_id=actor_id::text) then
    raise exception 'Account deletion unavailable' using errcode = '42501';
  end if;
  delete from arnite_private.account_deletion_proofs p
    where p.id=proof_id and p.user_id=actor_id and p.session_id=actor_session_id
      and p.verified_at > pg_catalog.statement_timestamp() - interval '5 minutes'
      and p.verified_at <= pg_catalog.statement_timestamp();
  if not found then raise exception 'Account deletion unavailable' using errcode = '42501'; end if;
  perform arnite_private.reserve_deleted_account_claims(actor_id);
  -- FK SET NULL is insufficient: the comment also carries a name and body.
  delete from public.arnite_comments c where c.user_id=actor_id;
  delete from auth.sessions s where s.user_id=actor_id;
  delete from auth.users u where u.id=actor_id;
  if not found then raise exception 'Account deletion unavailable' using errcode = '42501'; end if;
  return true;
end;
$$;
revoke all on function public.arnite_finalize_self_deletion(uuid,uuid,uuid)
  from public, anon, authenticated, service_role, supabase_auth_admin;
grant execute on function public.arnite_finalize_self_deletion(uuid,uuid,uuid) to service_role;
commit;
