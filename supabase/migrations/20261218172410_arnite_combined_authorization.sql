-- Composition for staged #44 browser MFA, #54 account restrictions, and
-- #57 live verified sessions. Prerequisites keep their activation flags off.
begin;
create function arnite_private.live_verified_account_session(actor uuid, session_ref uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  return not arnite_private.account_is_restricted(actor) and exists (
    select 1 from auth.sessions s join auth.users u on u.id=s.user_id
    where s.id=session_ref and s.user_id=actor
      and (s.not_after is null or s.not_after>statement_timestamp())
      and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=statement_timestamp())
  );
end;
$$;
revoke all on function arnite_private.live_verified_account_session(uuid,uuid)
  from public, anon, authenticated, service_role;

create or replace function arnite_private.verified_browser_session()
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  claims jsonb := auth.jwt();
  sid text := claims->>'session_id';
  expiry text := claims->>'exp';
begin
  if actor is null or claims->>'sub' is distinct from actor::text
      or claims->>'role' is distinct from 'authenticated'
      or claims->>'is_anonymous'='true' or claims->>'client_id' is not null
      or sid is null or sid !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or expiry is null or expiry !~ '^[0-9]{1,11}$' then return false; end if;
  if expiry::bigint <= extract(epoch from statement_timestamp()) then return false; end if;
  return arnite_private.live_verified_account_session(actor,sid::uuid);
end;
$$;

-- Retain #54's restriction and post-lift fresh-session rule even while the
-- stricter all-sessions policy is staged. This is used by the #57 profile,
-- role, private-content, storage and audit helpers in addition to consent.
create or replace function arnite_private.private_data_session_allowed()
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if not arnite_private.actor_account_available() then return false; end if;
  if (select enforce_verified_session from arnite_private.private_session_rollout where singleton) is false then return true; end if;
  return arnite_private.verified_browser_session();
end;
$$;

create or replace function arnite_private.claim_push_broadcast(actor uuid, request_id uuid)
returns table(endpoint text, p256dh text, auth_secret text)
language plpgsql security definer set search_path = '' as $$
begin
  perform arnite_private.assert_service_account_not_restricted(actor);
  if request_id is null or not exists (
    select 1 from public.arnite_profiles p join public.arnite_account_acknowledgments a on a.user_id = p.id
    join arnite_private.account_policy_config c on a.policy_version = c.current_version
    where p.id = actor and p.role = 'owner'
  ) then
    raise exception 'Only the acknowledged owner can publish' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:push:broadcast'));
  delete from arnite_private.push_broadcasts where created_at <= statement_timestamp() - interval '1 day';
  if exists (select 1 from arnite_private.push_broadcasts where id = request_id) then
    raise sqlstate 'PT409' using message = 'Already attempted';
  end if;
  if exists (select 1 from arnite_private.push_broadcasts where created_at > statement_timestamp() - interval '5 minutes') then
    raise sqlstate 'PT429' using message = 'Please wait before sending another update';
  end if;
  insert into arnite_private.push_broadcasts(id) values (request_id);
  return query
  select s.endpoint, s.p256dh, s.auth_secret from arnite_private.push_subscriptions s
  join public.arnite_account_acknowledgments a on a.user_id = s.user_id
  join arnite_private.account_policy_config c on c.current_version = a.policy_version
  order by s.subscribed_at, s.endpoint limit 64;
end;
$$;

-- Old deployments cannot claim if either protection was already activated.
-- This preserves the closed #44 legacy switch rather than recreating it open.
create or replace function public.arnite_claim_push_broadcast(actor uuid, request_id uuid)
returns table(endpoint text,p256dh text,auth_secret text)
language plpgsql security definer set search_path = '' as $$
begin
  perform arnite_private.assert_service_account_not_restricted(actor);
  if (select legacy_allowed from arnite_private.push_step_up_rollout where singleton for share) is distinct from true then
    raise sqlstate 'PT428' using message='Authenticator verification is required';
  end if;
  if (select enforce_verified_session from arnite_private.private_session_rollout where singleton for share) is distinct from false then
    raise insufficient_privilege using message='A verified active session is required';
  end if;
  return query select c.endpoint,c.p256dh,c.auth_secret from arnite_private.claim_push_broadcast(actor,request_id) c;
end;
$$;

-- Verified identity without step-up is allowed only while the existing legacy
-- transition is open. The trusted server submits the session from Auth-signed
-- claims, never a browser parameter. Both approvals still share the same quota.
create function public.arnite_claim_session_push_broadcast(actor uuid, request_id uuid, session_ref uuid)
returns table(endpoint text,p256dh text,auth_secret text)
language plpgsql security definer set search_path = '' as $$
begin
  perform arnite_private.assert_service_account_not_restricted(actor);
  if (select legacy_allowed from arnite_private.push_step_up_rollout where singleton for share) is distinct from true then
    raise sqlstate 'PT428' using message='Authenticator verification is required';
  end if;
  if not arnite_private.live_verified_account_session(actor,session_ref) then
    raise insufficient_privilege using message='A verified active session is required';
  end if;
  perform 1 from auth.sessions s where s.id=session_ref and s.user_id=actor
    and (s.not_after is null or s.not_after>statement_timestamp()) for share;
  if not found then raise insufficient_privilege using message='A verified active session is required'; end if;
  return query select c.endpoint,c.p256dh,c.auth_secret from arnite_private.claim_push_broadcast(actor,request_id) c;
end;
$$;
revoke all on function public.arnite_claim_session_push_broadcast(uuid,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.arnite_claim_session_push_broadcast(uuid,uuid,uuid) to service_role;

create or replace function public.arnite_claim_verified_push_broadcast(
  actor uuid, request_id uuid, session_ref uuid, verified_at_seconds bigint
)
returns table(endpoint text, p256dh text, auth_secret text)
language plpgsql security definer set search_path = '' as $$
declare
  now_seconds bigint := floor(extract(epoch from statement_timestamp()))::bigint;
begin
  -- Same ordering as restriction mutations: take the scope lock before
  -- acquiring the session/factor row locks to avoid a mutual wait.
  perform arnite_private.assert_service_account_not_restricted(actor);
  -- Don't ask an otherwise valid member for proof of an owner-only action.
  perform 1 from public.arnite_profiles p where p.id=actor and p.role='owner' for share;
  if not found then raise insufficient_privilege using message='Owner authorization required'; end if;
  if not arnite_private.live_verified_account_session(actor,session_ref) then
    raise insufficient_privilege using message='A verified active Arnite session is required';
  end if;
  if verified_at_seconds is null or verified_at_seconds < now_seconds - 300
     or verified_at_seconds > now_seconds + 10 then
    raise sqlstate 'PT428' using message = 'Authenticator verification is required';
  end if;
  perform 1 from auth.sessions s
    join auth.mfa_factors f on f.id = s.factor_id and f.user_id = s.user_id
    where s.id = session_ref and s.user_id = actor and s.aal = 'aal2'
      and (s.not_after is null or s.not_after > statement_timestamp())
      and f.status = 'verified' and f.factor_type = 'totp'
    for share of s,f;
  if not found then
    raise sqlstate 'PT428' using message = 'Authenticator verification is required';
  end if;
  return query select c.endpoint,c.p256dh,c.auth_secret from arnite_private.claim_push_broadcast(actor,request_id) c;
end;
$$;

commit;
