begin;
-- Limited rollout. No canary data automatically inserted; ordinary identities cannot be moderated.
create table arnite_private.account_control_canaries(
  account_id uuid primary key references public.arnite_profiles(id) on delete restrict,
  ordinal integer unique not null check (ordinal between 1 and 3)
);
alter table arnite_private.account_control_canaries enable row level security;
revoke all on arnite_private.account_control_canaries from public,anon,authenticated,service_role;
alter table arnite_private.account_restrictions add constraint arnite_restrictions_canary_fk foreign key(account_id) references arnite_private.account_control_canaries(account_id) on delete restrict not valid;
create function arnite_private.configure_account_control_canaries(expected_creator uuid, expected_targets uuid[])
returns void language plpgsql security invoker set search_path='' as $$
begin
  lock table public.arnite_profiles in share row exclusive mode;
  if cardinality(expected_targets) is distinct from 3 or (select count(distinct x) from unnest(expected_targets)x)<>3
    or exists (select 1 from arnite_private.account_control_canaries)
    or not exists(select 1 from arnite_private.account_control_config where singleton and creator_id=expected_creator and not enabled)
    or exists(select 1 from unnest(expected_targets) with ordinality as x(id,n)
      left join public.arnite_profiles p on p.id=x.id
      where p.id is null or p.id=expected_creator or p.role<>'commenter'
        or p.display_name is distinct from 'Fake '||x.n::text
        or p.email is distinct from 'fake'||x.n::text||'@arnite-canary.invalid')
  then raise insufficient_privilege using message='Three exact non-owner synthetic canary accounts are required'; end if;
  insert into arnite_private.account_control_canaries(account_id,ordinal)
  select id,n::integer from unnest(expected_targets) with ordinality as x(id,n);
end;
$$;
revoke all on function arnite_private.configure_account_control_canaries(uuid,uuid[]) from public,anon,authenticated,service_role;
create or replace function arnite_private.enable_account_control(expected_creator uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  lock table public.arnite_profiles in share row exclusive mode;
  if (select count(*) from arnite_private.account_control_canaries)<>3 then raise insufficient_privilege using message='Exact canary accounts are required'; end if;
  if not exists (select 1 from arnite_private.account_control_config
       where singleton and creator_id=expected_creator and not enabled)
      or (select count(*) from public.arnite_profiles where role='owner') <> 1
      or not exists (select 1 from auth.mfa_factors f where f.user_id=expected_creator
        and f.factor_type='totp' and f.status='verified') then
    raise exception 'Creator binding and recovery readiness are required' using errcode='42501';
  end if;
  -- Do not change the existing single-owner invariant.
  update arnite_private.account_control_config set enabled=true where singleton;
end;
$$;
revoke all on function arnite_private.enable_account_control(uuid) from public, anon, authenticated, service_role;

create or replace function arnite_private.account_control_roles(target uuid, operation text, new_role text default null)
returns table(caller uuid, target_role text)
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  creator uuid;
  locked_target_role text;
begin
  if not coalesce(arnite_private.my_role() = 'owner',false) then raise insufficient_privilege; end if;
  -- Serialize mutations before acquiring per-account locks to avoid cross-owner deadlocks.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:account-control'));
  if not arnite_private.account_policy_allows_access() or target is null or target=actor then
    raise insufficient_privilege using message='You cannot change this account';
  end if;
  select creator_id into creator from arnite_private.account_control_config where singleton and enabled;
  if creator is null then raise sqlstate 'PT503' using message='Account controls are not enabled'; end if;
  if (select count(*) from arnite_private.account_control_canaries)<>3 then raise sqlstate 'PT503' using message='Canary controls unavailable'; end if;
  if not exists (select 1 from arnite_private.account_control_canaries c where c.account_id=target) then raise insufficient_privilege using message='This account is outside the canary'; end if;
  if actor is distinct from creator or target=creator then raise insufficient_privilege using message='The original creator is protected'; end if;
  select p.role into actor_role from public.arnite_profiles p where p.id=actor for share;
  select p.role into locked_target_role from public.arnite_profiles p where p.id=target for update;
  if actor_role is null or locked_target_role is null or actor_role<>'owner'
      or locked_target_role='owner' or new_role='owner' then
    raise insufficient_privilege using message='You cannot change this account';
  end if;
  perform arnite_private.require_recent_account_control_totp(actor);
  return query select actor,locked_target_role;
end;
$$;
revoke all on function arnite_private.account_control_roles(uuid,text,text) from public, anon, authenticated, service_role;

-- Status for the actual displayed directory page; do not infer active state from a truncated global list.
create or replace function arnite_private.account_control_status_for(p_targets uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); creator uuid;
begin
  if actor is null or arnite_private.my_role() is distinct from 'owner' or not arnite_private.account_policy_allows_access() then raise insufficient_privilege; end if;
  if p_targets is null or cardinality(p_targets)>50 or array_position(p_targets,null) is not null then raise invalid_parameter_value; end if;
  select c.creator_id into creator from arnite_private.account_control_config c where c.singleton and c.enabled;
  if creator is null then return jsonb_build_object('enabled',false); end if;
  if actor is distinct from creator then raise insufficient_privilege; end if;
  if (select count(*) from arnite_private.account_control_canaries)<>3 then return jsonb_build_object('enabled',false); end if;
  return jsonb_build_object('enabled',true,'creator',true,'canary',true,'allowed_ids',coalesce((select jsonb_agg(c.account_id) from arnite_private.account_control_canaries c where c.account_id=any(p_targets)),'[]'::jsonb),'restrictions',coalesce((select jsonb_agg(to_jsonb(x)) from (
    select r.account_id as id,r.status,r.expires_at
    from arnite_private.account_restrictions r join public.arnite_profiles p on p.id=r.account_id
    where r.account_id=any(p_targets) and r.account_id<>creator and arnite_private.account_is_restricted(r.account_id)
  )x),'[]'::jsonb));
end;
$$;
revoke all on function arnite_private.account_control_status_for(uuid[]) from public,anon,authenticated,service_role;
grant execute on function arnite_private.account_control_status_for(uuid[]) to authenticated;
create or replace function public.arnite_account_control_status_for(p_targets uuid[])
returns jsonb language sql stable security invoker set search_path='' as $$
 select arnite_private.account_control_status_for(p_targets);
$$;
revoke all on function public.arnite_account_control_status_for(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.arnite_account_control_status_for(uuid[]) to authenticated;
-- Roll back control visibility without reviving any prior revoked tokens.
-- The operator must clear active canary restrictions first.
create function arnite_private.disable_account_control_canary(expected_creator uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:account-control'));
  if not exists(select 1 from arnite_private.account_control_config where singleton and creator_id=expected_creator and enabled)
    or exists(select 1 from arnite_private.account_restrictions r where arnite_private.account_is_restricted(r.account_id))
  then raise insufficient_privilege using message='Clear all active canary restrictions before retiring controls'; end if;
  update arnite_private.account_control_config set enabled=false where singleton;
end;
$$;
revoke all on function arnite_private.disable_account_control_canary(uuid) from public,anon,authenticated,service_role;
commit;