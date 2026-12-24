begin;
-- Account controls are explicitly reserved for the bound owner. Existing staff role permissions are unchanged.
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

create or replace function arnite_private.account_control_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text := arnite_private.my_role();
  creator uuid;
begin
  if actor is null or actor_role is null or actor_role<>'owner' or not arnite_private.account_policy_allows_access() then
    raise insufficient_privilege;
  end if;
  select c.creator_id into creator from arnite_private.account_control_config c where c.singleton and c.enabled;
  if creator is null then return jsonb_build_object('enabled',false); end if;
  if actor is distinct from creator then raise insufficient_privilege; end if;
  return jsonb_build_object('enabled',true,'creator',actor=creator,
    'restrictions',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select r.account_id as id, r.status, r.expires_at
      from arnite_private.account_restrictions r join public.arnite_profiles p on p.id=r.account_id
      where arnite_private.account_is_restricted(p.id) and p.id<>actor and p.id<>creator
      order by p.created_at desc,p.id limit 200
    ) x),'[]'::jsonb));
end;
$$;
revoke all on function arnite_private.account_control_status() from public, anon, authenticated, service_role;
grant execute on function arnite_private.account_control_status() to authenticated;
commit;
