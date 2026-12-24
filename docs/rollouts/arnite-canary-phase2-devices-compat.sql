-- Separate compatibility gate when the exact #81 Active Devices migration is installed.
-- Check expected provider-side canonical definition before changing one private helper.
begin;
do $guard$
begin
 if to_regprocedure('arnite_private.require_device_session(uuid)') is null
 or to_regprocedure('arnite_private.canary_phase2_access()') is null
 or md5(pg_get_functiondef('arnite_private.require_device_session(uuid)'::regprocedure))<>'fccdd1e75244db7e69fc6a170ca23768'
 or (select prosecdef from pg_proc where oid='arnite_private.require_device_session(uuid)'::regprocedure)
 then raise exception 'Active Devices compatibility requires reviewed exact #81 helper'; end if;
end;
$guard$;
create or replace function arnite_private.require_device_session(expected_user_id uuid)
returns uuid language plpgsql volatile security invoker set search_path = '' as $$
declare
  actor uuid := auth.uid();
  claimed_session text := auth.jwt() ->> 'session_id';
  current_device uuid;
begin
  -- Exact three synthetic canaries only; ordinary identities return true before any state lookup.
  if not arnite_private.canary_phase2_access() then raise insufficient_privilege using message='Account access is temporarily unavailable'; end if;
  if actor is null or actor is distinct from expected_user_id or auth.jwt() ->> 'is_anonymous' = 'true' or claimed_session is null
    or claimed_session !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception 'Sign in again to use Active devices' using errcode = '42501';
  end if;
  current_device := claimed_session::uuid;
  if not exists (
    select 1 from auth.sessions s where s.id = current_device and s.user_id = actor
      and s.oauth_client_id is null and (s.not_after is null or s.not_after > statement_timestamp())
  ) or not exists (
    select 1 from public.arnite_account_acknowledgments a
    join arnite_private.account_policy_config c on c.current_version = a.policy_version
    where a.user_id = actor
  ) then
    raise exception 'A current site session and policy acknowledgment are required' using errcode = '42501';
  end if;
  return current_device;
end;
$$;


-- Existing ACL remains unchanged; helper still SECURITY INVOKER, called by existing private definer wrappers.
commit;
