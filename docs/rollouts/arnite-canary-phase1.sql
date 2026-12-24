-- Phase 1 only: explicitly reviewed standalone production-preparation candidate.
-- DO NOT apply with the four existing account-control migrations or use to activate controls.
-- It creates only new private metadata and a new hard-disabled owner readiness RPC.
begin;

do $guard$
begin
  if to_regclass('arnite_private.account_control_config') is not null
    or to_regclass('arnite_private.account_restrictions') is not null
    or to_regprocedure('public.arnite_account_control_status_for(uuid[])') is not null
    or to_regprocedure('public.arnite_account_access_token_hook(jsonb)') is not null then
    raise exception 'Phase 1 requires the existing pre-moderation schema';
  end if;
end;
$guard$;

create table arnite_private.canary_phase1_config (
  singleton boolean primary key default true check(singleton),
  creator_id uuid not null,
  enabled boolean not null default false check(enabled=false),
  prepared_at timestamptz not null default statement_timestamp()
);
create table arnite_private.canary_phase1_targets (
  account_id uuid primary key,
  slot integer not null unique check(slot between 1 and 3)
);
-- No foreign keys or triggers on existing tables. No real user rows are read or written by installation.
alter table arnite_private.canary_phase1_config enable row level security;
alter table arnite_private.canary_phase1_targets enable row level security;
revoke all on arnite_private.canary_phase1_config,arnite_private.canary_phase1_targets from public,anon,authenticated,service_role;

create function arnite_private.prepare_canary_phase1(expected_creator uuid, expected_targets uuid[])
returns void language plpgsql security invoker set search_path='' as $$
begin
  if expected_creator is null
    or (select count(*) from public.arnite_profiles where role='owner')<>1
    or not exists(select 1 from public.arnite_profiles p join auth.mfa_factors f on f.user_id=p.id
      where p.id=expected_creator and p.role='owner' and f.factor_type='totp' and f.status='verified')
    or cardinality(expected_targets) is distinct from 3
    or (select count(distinct x) from unnest(expected_targets)x)<>3
    or exists(select 1 from arnite_private.canary_phase1_config)
    or exists(select 1 from arnite_private.canary_phase1_targets)
    or exists(select 1 from unnest(expected_targets) with ordinality as x(id,n)
      left join public.arnite_profiles p on p.id=x.id
      left join auth.users u on u.id=x.id
      where p.id is null or p.id=expected_creator or p.role<>'commenter'
        or p.display_name is distinct from 'Fake '||x.n::text
        or p.email is distinct from 'fake'||x.n::text||'@arnite-canary.invalid'
        or u.email is distinct from p.email or u.email_confirmed_at is null)
  then raise insufficient_privilege using message='Exact confirmed synthetic canary preparation is required'; end if;
  insert into arnite_private.canary_phase1_config(creator_id) values(expected_creator);
  insert into arnite_private.canary_phase1_targets(account_id,slot)
    select id,n::integer from unnest(expected_targets) with ordinality as x(id,n);
end;
$$;
revoke all on function arnite_private.prepare_canary_phase1(uuid,uuid[]) from public,anon,authenticated,service_role;

create function arnite_private.canary_phase1_status(p_targets uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or arnite_private.my_role() is distinct from 'owner'
    or not arnite_private.account_policy_allows_access() then raise insufficient_privilege; end if;
  if p_targets is null or cardinality(p_targets)>50 or array_position(p_targets,null) is not null then raise invalid_parameter_value; end if;
  return jsonb_build_object('enabled',false,'prepared',
    exists(select 1 from arnite_private.canary_phase1_config c where c.singleton and c.creator_id=actor)
      and (select count(*) from arnite_private.canary_phase1_targets)=3);
end;
$$;
revoke all on function arnite_private.canary_phase1_status(uuid[]) from public,anon,authenticated,service_role;
grant execute on function arnite_private.canary_phase1_status(uuid[]) to authenticated;

create function public.arnite_account_control_status_for(p_targets uuid[])
returns jsonb language sql stable security invoker set search_path='' as $$
  select arnite_private.canary_phase1_status(p_targets);
$$;
revoke all on function public.arnite_account_control_status_for(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.arnite_account_control_status_for(uuid[]) to authenticated;

-- No arnite_restrict_account RPC, no auth hook, no existing RLS policy changes, no enable operation.
commit;