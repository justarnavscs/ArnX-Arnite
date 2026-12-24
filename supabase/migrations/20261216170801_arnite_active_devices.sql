-- The documented session_id JWT claim identifies an auth.sessions row.
-- Fail the migration if session deletion wouldn't also remove its refresh tokens.
do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute source_col on source_col.attrelid = c.conrelid
      and source_col.attnum = c.conkey[1] and source_col.attname = 'session_id'
    join pg_catalog.pg_attribute target_col on target_col.attrelid = c.confrelid
      and target_col.attnum = c.confkey[1] and target_col.attname = 'id'
    where c.contype = 'f' and c.conrelid = 'auth.refresh_tokens'::regclass
      and c.confrelid = 'auth.sessions'::regclass and c.confdeltype = 'c'
      and pg_catalog.cardinality(c.conkey) = 1 and pg_catalog.cardinality(c.confkey) = 1
  ) then
    raise exception 'Supabase session cascade unavailable; Active devices not installed';
  end if;
  perform s.id, s.user_id, s.created_at, s.not_after, s.user_agent, s.oauth_client_id
    from auth.sessions s where false;
end;
$$;

create function arnite_private.require_device_session(expected_user_id uuid)
returns uuid language plpgsql volatile security invoker set search_path = '' as $$
declare
  actor uuid := auth.uid();
  claimed_session text := auth.jwt() ->> 'session_id';
  current_device uuid;
begin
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

create function arnite_private.list_device_sessions(expected_user_id uuid)
returns table(session_id uuid, current_device boolean, browser text, platform text, signed_in_at timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare
  this_device uuid := arnite_private.require_device_session(expected_user_id);
begin
  return query
    select s.id, s.id = this_device,
      case
        when ua.value like '%edg/%' or ua.value like '%edga/%' or ua.value like '%edgios/%' then 'Edge'
        when ua.value like '%samsungbrowser/%' then 'Samsung Internet'
        when ua.value like '%opr/%' or ua.value like '%opera/%' then 'Opera'
        when ua.value like '%firefox/%' or ua.value like '%fxios/%' then 'Firefox'
        when ua.value like '%chrome/%' or ua.value like '%crios/%' or ua.value like '%chromium/%' then 'Chrome'
        when ua.value like '%safari/%' then 'Safari'
        else 'Unknown browser'
      end,
      case
        when ua.value like '%android%' then 'Android'
        when ua.value like '%iphone%' or ua.value like '%ipad%' or ua.value like '%ipod%' then 'iOS / iPadOS'
        when ua.value like '%windows%' then 'Windows'
        when ua.value like '%macintosh%' or ua.value like '%mac os%' then 'macOS'
        when ua.value like '%cros%' then 'ChromeOS'
        when ua.value like '%linux%' then 'Linux'
        else 'Unknown platform'
      end,
      pg_catalog.date_trunc('minute', s.created_at)
    from auth.sessions s
    cross join lateral (select pg_catalog.lower(pg_catalog.left(s.user_agent, 512)) as value) ua
    where s.user_id = expected_user_id and s.oauth_client_id is null
      and (s.not_after is null or s.not_after > statement_timestamp())
    order by (s.id = this_device) desc, s.created_at desc nulls last, s.id
    limit 51;
end;
$$;

create function arnite_private.end_device_sessions(expected_user_id uuid, expected_session_id uuid, action text, target_session_id uuid)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  this_device uuid;
  affected integer;
begin
  if actor is null or actor is distinct from expected_user_id or expected_session_id is null then
    raise exception 'Sign in again to use Active devices' using errcode = '42501';
  end if;
  if not coalesce((action = 'single' and target_session_id is not null)
      or (action = 'others' and target_session_id is null), false) then
    raise exception 'Invalid sign-out action' using errcode = '22023';
  end if;
  -- Serializes sign-outs from multiple devices belonging to this account.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('arnite:devices:' || actor::text, 0));
  this_device := arnite_private.require_device_session(expected_user_id);
  if this_device is distinct from expected_session_id then
    raise exception 'Your current session changed; refresh Active devices' using errcode = '42501';
  end if;
  if target_session_id = this_device then
    raise exception 'Use the account sign-out button for this device' using errcode = '22023';
  end if;
  -- Security-sensitive session revocation remains bounded even for the owner.
  insert into arnite_private.write_limits as existing
    (user_id, action, window_start, request_count)
  values (actor, 'device_end', statement_timestamp(), 1)
  on conflict on constraint write_limits_pkey do update
  set request_count = case when existing.window_start <= statement_timestamp() - interval '1 minute'
      then 1 else existing.request_count + 1 end,
      window_start = case when existing.window_start <= statement_timestamp() - interval '1 minute'
      then statement_timestamp() else existing.window_start end
  where existing.window_start <= statement_timestamp() - interval '1 minute'
     or existing.request_count < 10;
  if not found then
    raise sqlstate 'PT429' using message = 'Too many session changes. Wait a minute and try again.';
  end if;
  delete from auth.sessions s
    where s.user_id = actor and s.id <> this_device and s.oauth_client_id is null
    and (action = 'others' or s.id = target_session_id);
  get diagnostics affected = row_count;
  return affected;
end;
$$;

create function public.arnite_list_device_sessions(expected_user_id uuid)
returns table(session_id uuid, current_device boolean, browser text, platform text, signed_in_at timestamptz)
language sql volatile security invoker set search_path = '' as $$
  select * from arnite_private.list_device_sessions(expected_user_id)
$$;
create function public.arnite_end_device_session(expected_user_id uuid, expected_session_id uuid, target_session_id uuid)
returns integer language sql volatile security invoker set search_path = '' as $$
  select arnite_private.end_device_sessions(expected_user_id, expected_session_id, 'single', target_session_id)
$$;
create function public.arnite_end_other_device_sessions(expected_user_id uuid, expected_session_id uuid)
returns integer language sql volatile security invoker set search_path = '' as $$
  select arnite_private.end_device_sessions(expected_user_id, expected_session_id, 'others', null)
$$;

revoke all on function arnite_private.require_device_session(uuid), arnite_private.list_device_sessions(uuid),
  arnite_private.end_device_sessions(uuid,uuid,text,uuid), public.arnite_list_device_sessions(uuid),
  public.arnite_end_device_session(uuid,uuid,uuid), public.arnite_end_other_device_sessions(uuid,uuid)
from public, anon, authenticated, service_role;
grant execute on function arnite_private.list_device_sessions(uuid), arnite_private.end_device_sessions(uuid,uuid,text,uuid),
  public.arnite_list_device_sessions(uuid), public.arnite_end_device_session(uuid,uuid,uuid),
  public.arnite_end_other_device_sessions(uuid,uuid)
to authenticated;
