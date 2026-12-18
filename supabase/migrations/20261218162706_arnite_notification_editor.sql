-- Depends on the staged, recent-TOTP browser push migration.
-- No user is assigned the new role. Keeping legacy sending during rollout
-- also keeps delegate assignment blocked. Reconcile Writer PR #32 before
-- merging either role-constraint migration on top of the other.
begin;
alter table public.arnite_profiles drop constraint arnite_profiles_role_check;
alter table public.arnite_profiles add constraint arnite_profiles_role_check
  check (role in ('owner','admin','notification_editor','moderator','commenter','viewer'));
alter table arnite_private.push_broadcasts add column claimed_by uuid;

create function arnite_private.require_recent_push_totp(actor uuid, session_ref uuid, verified_at_seconds bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare
  now_seconds bigint := floor(extract(epoch from statement_timestamp()))::bigint;
begin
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
end;
$$;
revoke all on function arnite_private.require_recent_push_totp(uuid,uuid,bigint) from public, anon, authenticated, service_role;

create or replace function arnite_private.claim_push_broadcast(actor uuid, request_id uuid)
returns table(endpoint text, p256dh text, auth_secret text)
language plpgsql security definer set search_path = '' as $$
begin
  if request_id is null or not exists (
    select 1 from public.arnite_profiles p join public.arnite_account_acknowledgments a on a.user_id = p.id
    join arnite_private.account_policy_config c on a.policy_version = c.current_version
    where p.id = actor and p.role in ('owner','notification_editor')
  ) then
    raise exception 'Only an acknowledged browser sender can publish' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:push:broadcast'));
  delete from arnite_private.push_broadcasts where created_at <= statement_timestamp() - interval '1 day';
  if exists (select 1 from arnite_private.push_broadcasts where id = request_id) then
    raise sqlstate 'PT409' using message = 'Already attempted';
  end if;
  if exists (select 1 from arnite_private.push_broadcasts where created_at > statement_timestamp() - interval '5 minutes') then
    raise sqlstate 'PT429' using message = 'Please wait before sending another update';
  end if;
  insert into arnite_private.push_broadcasts(id, claimed_by) values (request_id, actor);
  return query
  select s.endpoint, s.p256dh, s.auth_secret from arnite_private.push_subscriptions s
  join public.arnite_account_acknowledgments a on a.user_id = s.user_id
  join arnite_private.account_policy_config c on c.current_version = a.policy_version
  order by s.subscribed_at, s.endpoint limit 64;
end;
$$;

create or replace function public.arnite_claim_push_broadcast(actor uuid, request_id uuid)
returns table(endpoint text, p256dh text, auth_secret text)
language plpgsql security definer set search_path = '' as $$
begin
  if (select legacy_allowed from arnite_private.push_step_up_rollout where singleton for share) is distinct from true then
    raise sqlstate 'PT428' using message = 'Authenticator verification is required';
  end if;
  if not exists (select 1 from public.arnite_profiles p where p.id=actor and p.role='owner') then
    raise insufficient_privilege using message='Only the owner can use legacy broadcasting';
  end if;
  return query select c.endpoint,c.p256dh,c.auth_secret from arnite_private.claim_push_broadcast(actor,request_id) c;
end;
$$;

create or replace function public.arnite_claim_verified_push_broadcast(
  actor uuid, request_id uuid, session_ref uuid, verified_at_seconds bigint
)
returns table(endpoint text, p256dh text, auth_secret text)
language plpgsql security definer set search_path = '' as $$
begin
  perform arnite_private.require_recent_push_totp(actor, session_ref, verified_at_seconds);
  -- Lock role membership until the claim transaction is decided.
  perform 1 from public.arnite_profiles p where p.id=actor
    and p.role in ('owner','notification_editor') for share;
  if not found then raise insufficient_privilege; end if;
  return query select c.endpoint,c.p256dh,c.auth_secret from arnite_private.claim_push_broadcast(actor,request_id) c;
end;
$$;

create or replace function public.arnite_record_push_activity(
  actor uuid, request_id uuid, attempted_count integer, accepted_count integer,
  expired_count integer, failed_count integer, cleanup_count integer
)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.arnite_profiles p
    join public.arnite_account_acknowledgments a on a.user_id=p.id
    join arnite_private.account_policy_config c on c.current_version=a.policy_version
    where p.id=actor and p.role in ('owner','notification_editor')
  ) then
    raise insufficient_privilege using message='Only an acknowledged browser sender can record results';
  end if;
  update arnite_private.push_activity p set
    result_at=statement_timestamp(), attempted=attempted_count, accepted=accepted_count,
    expired=expired_count, failed=failed_count, cleanup_failures=cleanup_count
  where p.request_id=arnite_record_push_activity.request_id and p.result_at is null
    and exists (select 1 from arnite_private.push_broadcasts b
      where b.id=p.request_id and (b.claimed_by=actor or (b.claimed_by is null and exists (
        select 1 from public.arnite_profiles a where a.id=actor and a.role='owner'
      ))))
    and p.started_at > statement_timestamp() - interval '1 hour';
  return found;
end;
$$;

create or replace function arnite_private.set_role(target uuid, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor_role text;
  target_role text;
  claims jsonb;
  session_text text;
  totp_at bigint;
begin
  if not arnite_private.account_policy_allows_access() then
    raise exception 'Review the account policies before using this feature' using errcode = '42501';
  end if;
  if new_role is null or new_role not in ('admin', 'notification_editor', 'moderator', 'commenter', 'viewer') then
    raise exception 'Invalid role' using errcode = '22023';
  end if;
  select role into actor_role from public.arnite_profiles where id = auth.uid() for share;
  if actor_role is null or actor_role not in ('owner', 'admin') or target = auth.uid() then
    raise exception 'You cannot assign this role' using errcode = '42501';
  end if;
  select role into target_role from public.arnite_profiles where id = target for update;
  if target_role is null or target_role = 'owner' or (actor_role = 'admin' and target_role = 'admin') then
    raise exception 'You cannot change this account' using errcode = '42501';
  end if;
  if new_role = 'notification_editor' or target_role = 'notification_editor' then
    if actor_role <> 'owner' then
      raise insufficient_privilege using message='Only the owner can change the notification editor role';
    end if;
    if new_role = 'notification_editor' and
        (select legacy_allowed from arnite_private.push_step_up_rollout where singleton for share) is distinct from false then
      raise sqlstate 'PT503' using message='Notification editor is not available until guarded sending is activated';
    end if;
    claims := auth.jwt();
    session_text := claims->>'session_id';
    if claims->>'aal' is distinct from 'aal2' or claims->>'role' is distinct from 'authenticated'
      or claims->>'is_anonymous' = 'true' or claims->>'client_id' is not null
      or session_text is null or session_text !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12} = new_role where id = target;
end;
$$; then
      raise sqlstate 'PT428' using message='Authenticator verification is required';
    end if;
    select max(case when jsonb_typeof(e.value->'timestamp')='number'
        and e.value->>'timestamp' ~ '^[0-9]{1,10} = new_role where id = target;
end;
$$; then (e.value->>'timestamp')::bigint end)
      into totp_at from jsonb_array_elements(
        case when jsonb_typeof(claims->'amr')='array' then claims->'amr' else '[]'::jsonb end
      ) e
      where e.value->>'method'='totp';
    perform arnite_private.require_recent_push_totp(auth.uid(), session_text::uuid, totp_at);
  end if;
  update public.arnite_profiles set role = new_role where id = target;
end;
$$;

commit;
