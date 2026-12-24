-- Private proposal, not a production migration. Existing owner singleton unchanged.
-- Phase 1: additive, disabled metadata and helpers only.
create table arnite_private.coowner_config(singleton boolean primary key default true check(singleton),
  creator uuid not null, enabled boolean not null default false);
insert into arnite_private.coowner_config(singleton,creator)
select true,id from public.arnite_profiles where role='owner';
-- Fail migration if there is no original Owner to pin.
do $$ begin if not exists(select 1 from arnite_private.coowner_config) then raise exception 'Original owner required'; end if; end $$;
create table arnite_private.coowner_role_audit (
  event_id bigint generated always as identity primary key,
  actor uuid not null,target uuid not null,old_role text not null,new_role text not null,
  at timestamptz not null default statement_timestamp(),check(old_role<>new_role)
);
alter table arnite_private.coowner_config enable row level security;
alter table arnite_private.coowner_role_audit enable row level security;
revoke all on arnite_private.coowner_config,arnite_private.coowner_role_audit from public,anon,authenticated,service_role;
create function arnite_private.coowner_audit_immutable() returns trigger language plpgsql set search_path='' as $$
begin raise insufficient_privilege using message='Audit is append-only'; end $$;
revoke all on function arnite_private.coowner_audit_immutable() from public,anon,authenticated,service_role;
create trigger arnite_coowner_audit_immutable before update or delete or truncate on arnite_private.coowner_role_audit
for each statement execute function arnite_private.coowner_audit_immutable();

-- Independent of the dormant account-controls migration and #99.
create function arnite_private.coowner_live_proof(actor uuid, fresh boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare claims jsonb:=auth.jwt(); sid text:=claims->>'session_id'; proof bigint;
  now_seconds bigint:=floor(extract(epoch from statement_timestamp()))::bigint;
begin
  if actor is null or actor is distinct from auth.uid() or claims->>'sub' is distinct from actor::text
      or claims->>'role' is distinct from 'authenticated' or claims->>'aal' is distinct from 'aal2'
      or claims->>'is_anonymous' is distinct from 'false' or claims->>'client_id' is not null
      or sid is null or sid !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then return false; end if;
  if fresh then
    select max(case when jsonb_typeof(e.value->'timestamp')='number'
      and e.value->>'timestamp' ~ '^[0-9]{1,10}$' then (e.value->>'timestamp')::bigint end) into proof
    from jsonb_array_elements(case when jsonb_typeof(claims->'amr')='array' then claims->'amr' else '[]'::jsonb end) e
    where e.value->>'method'='totp';
    if proof is null or proof<now_seconds-300 or proof>now_seconds+10 then return false; end if;
  end if;
  return exists(select 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
    join auth.users u on u.id=s.user_id join public.arnite_profiles p on p.id=u.id and p.email=u.email
    where s.id=sid::uuid and s.user_id=actor and s.aal::text='aal2'
    and s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp()) and f.status::text='verified' and f.factor_type::text='totp'
    and u.deleted_at is null and u.is_anonymous is false
    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=statement_timestamp()));
end $$;
revoke all on function arnite_private.coowner_live_proof(uuid,boolean) from public,anon,authenticated,service_role;
create function arnite_private.coowner_require_fresh(actor uuid) returns void language plpgsql security definer set search_path='' as $$
declare sid text:=auth.jwt()->>'session_id';
begin
 if not arnite_private.coowner_live_proof(actor,true) then raise sqlstate 'PT428' using message='Fresh authenticator required'; end if;
 perform 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
  join auth.users u on u.id=s.user_id where s.id=sid::uuid and s.user_id=actor for share of s,f,u;
 if not found or not arnite_private.coowner_live_proof(actor,true) then raise sqlstate 'PT428' using message='Fresh authenticator required'; end if;
end $$;
revoke all on function arnite_private.coowner_require_fresh(uuid) from public,anon,authenticated,service_role;
create function arnite_private.coowner_access() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from arnite_private.coowner_config c,public.arnite_profiles p
   where c.singleton and c.enabled and p.id=auth.uid() and p.role='co_owner')
   and arnite_private.account_policy_allows_access() and arnite_private.coowner_live_proof(auth.uid(),false)
$$;
revoke all on function arnite_private.coowner_access() from public,anon,authenticated,service_role;
grant execute on function arnite_private.coowner_access() to authenticated;

-- Phase 2: role constraint, transition trigger, targeted assignment RPC and explicit policies.
alter table public.arnite_profiles drop constraint arnite_profiles_role_check;
alter table public.arnite_profiles add constraint arnite_profiles_role_check
  check(role in ('owner','co_owner','admin','writer','moderator','commenter','viewer'));

-- Protect every Co-owner transition, including legacy/direct writers. No
-- deletion while privileged; original Owner must explicitly revoke first.
create function arnite_private.guard_coowner_transition() returns trigger
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); pinned uuid; enabled boolean;
begin
 if tg_op='INSERT' then
   if new.role='co_owner' then raise insufficient_privilege; end if; return new;
 elsif tg_op='DELETE' then
   if old.role='co_owner' then raise insufficient_privilege using message='Revoke Co-owner first'; end if; return old;
 end if;
 if old.role<>'co_owner' and new.role<>'co_owner' then return new; end if;
 if old.id is distinct from new.id then raise insufficient_privilege; end if;
 if old.role=new.role then return new; end if;
 select c.creator,c.enabled into pinned,enabled from arnite_private.coowner_config c where singleton for share;
 if actor is null or actor is distinct from pinned or actor=old.id or
   not exists(select 1 from public.arnite_profiles p where p.id=actor and p.role='owner') or
   not arnite_private.account_policy_allows_access() then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(actor);
 if new.role='co_owner' then
   if not coalesce(enabled,false) or old.role<>'admin' or 2 > (select count(*) from (
     select f.id from auth.users u join auth.mfa_factors f on f.user_id=u.id where u.id=old.id
     and u.deleted_at is null and u.is_anonymous is false and u.email=old.email and u.email=new.email
     and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=statement_timestamp())
     and f.status::text='verified' and f.factor_type::text='totp' for share of u,f) eligible_factors) then
     raise insufficient_privilege using message='Only confirmed non-banned Admin with two verified authenticators is eligible'; end if;
 elsif old.role='co_owner' and new.role<>'admin' then raise insufficient_privilege; end if;
 insert into arnite_private.coowner_role_audit(actor,target,old_role,new_role) values(actor,old.id,old.role,new.role);
 return new;
end $$;
revoke all on function arnite_private.guard_coowner_transition() from public,anon,authenticated,service_role;
create trigger arnite_guard_coowner_transition before insert or update of role,id or delete on public.arnite_profiles
for each row execute function arnite_private.guard_coowner_transition();

create function arnite_private.set_coowner(target uuid, expected_role text, promote boolean) returns void
language plpgsql security definer set search_path='' as $$
declare existing_role text; actor uuid:=auth.uid();
begin
 if actor is null or actor=target or not exists(select 1 from arnite_private.coowner_config c join public.arnite_profiles p on p.id=c.creator where c.creator=actor and p.role='owner')
  or not arnite_private.account_policy_allows_access() then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(actor);
 if promote is null or expected_role is distinct from (case when promote then 'admin' else 'co_owner' end) then raise invalid_parameter_value; end if;
 -- Trigger pins immutable creator, fresh proof, eligibility and audit.
 select role into existing_role from public.arnite_profiles where id=target for update;
 if existing_role is distinct from expected_role then raise sqlstate 'PT409' using message='Role changed; refresh and review'; end if;
 update public.arnite_profiles set role=case when promote then 'co_owner' else 'admin' end where id=target;
end $$;
revoke all on function arnite_private.set_coowner(uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function arnite_private.set_coowner(uuid,text,boolean) to authenticated;
create function public.arnite_set_coowner(target uuid,expected_role text,promote boolean) returns void
language sql security invoker set search_path='' as $$ select arnite_private.set_coowner(target,expected_role,promote) $$;
revoke all on function public.arnite_set_coowner(uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.arnite_set_coowner(uuid,text,boolean) to authenticated;

-- Do NOT broaden is_staff(): other owner-only and native moderation RPCs stay unchanged.
create policy arnite_coowner_directory on public.arnite_profiles for select to authenticated using ((select arnite_private.coowner_access()));
create policy arnite_coowner_blog_read on public.arnite_posts for select to authenticated using ((select arnite_private.coowner_access()));
create policy arnite_coowner_blog_insert on public.arnite_posts for insert to authenticated with check ((select arnite_private.coowner_access()));
create policy arnite_coowner_blog_update on public.arnite_posts for update to authenticated using ((select arnite_private.coowner_access())) with check ((select arnite_private.coowner_access()));
create policy arnite_coowner_comment_moderation on public.arnite_comments for delete to authenticated using ((select arnite_private.coowner_access()));
create policy arnite_coowner_site_draft_read on public.arnite_site_versions for select to authenticated using (stage='draft' and (select arnite_private.coowner_access()));
create policy arnite_coowner_site_draft_edit on public.arnite_site_versions for update to authenticated using (stage='draft' and (select arnite_private.coowner_access())) with check (stage='draft' and (select arnite_private.coowner_access()));
-- Phase 3: independently review the existing setter replacement; no rollout if denied.
create or replace function arnite_private.set_role(target uuid, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  target_role text;
begin
  if actor is null or actor = target or not arnite_private.account_policy_allows_access() then
    raise exception 'Only the site owner can change another account role' using errcode = '42501';
  end if;
  select role into actor_role from public.arnite_profiles where id = actor for share;
  if actor_role is null or actor_role not in ('owner','admin','co_owner') then
    raise exception 'You cannot assign this role' using errcode = '42501';
  end if;
  if new_role is null or new_role not in ('admin', 'writer', 'moderator', 'commenter', 'viewer') then
    raise exception 'Invalid role' using errcode = '22023';
  end if;
  select role into target_role from public.arnite_profiles where id = target for update;
  if target_role is null or target_role in ('owner','co_owner') or (actor_role = 'admin' and target_role = 'admin') then
    raise exception 'You cannot change this account' using errcode = '42501';
  end if;
  if actor_role = 'admin' and (target_role = 'writer' or new_role = 'writer') then
    raise exception 'Only the site owner can change the Writer role' using errcode = '42501';
  end if;
  if actor_role='co_owner' then
    if not arnite_private.coowner_access() then raise insufficient_privilege; end if;
    perform arnite_private.coowner_require_fresh(actor);
  end if;
  if target_role is distinct from new_role then
    if actor_role='co_owner' then
      insert into arnite_private.coowner_role_audit(actor,target,old_role,new_role) values(actor,target,target_role,new_role);
    end if;
    update public.arnite_profiles set role = new_role where id = target;
  end if;
end;
$$;

