-- INSTALLED INACTIVE. Do not bind or enable on production until the exact creator
-- identity, isolated Auth-hook/session-revocation rehearsal and recovery are confirmed.
begin;
create table arnite_private.account_control_config (
  singleton boolean primary key default true check (singleton),
  creator_id uuid not null references public.arnite_profiles(id) on delete restrict,
  enabled boolean not null default false
);
create table arnite_private.account_restrictions (
  account_id uuid primary key references public.arnite_profiles(id) on delete cascade,
  status text not null check (status in ('suspended','banned','cleared')),
  expires_at timestamptz,
  check ((status='suspended' and expires_at is not null) or (status<>'suspended' and expires_at is null))
);
create table arnite_private.account_control_events (
  event_id bigint generated always as identity primary key,
  actor_id uuid not null, target_id uuid not null,
  action text not null check (action in ('suspended','banned','cleared','role_changed')),
  old_role text, new_role text, expires_at timestamptz,
  occurred_at timestamptz not null default statement_timestamp()
);
alter table arnite_private.account_control_config enable row level security;
alter table arnite_private.account_restrictions enable row level security;
alter table arnite_private.account_control_events enable row level security;
revoke all on arnite_private.account_control_config, arnite_private.account_restrictions, arnite_private.account_control_events
  from public, anon, authenticated, service_role;

-- Operator only; invocation binds a reviewed exact ID, never "first account" or a string in source control.
create function arnite_private.bind_arnite_creator(expected_creator uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  lock table public.arnite_profiles in share row exclusive mode;
  if exists (select 1 from arnite_private.account_control_config)
      or expected_creator is null
      or (select count(*) from public.arnite_profiles where role='owner') <> 1
      or not exists (select 1 from public.arnite_profiles where id=expected_creator and role='owner')
      or not exists (select 1 from auth.mfa_factors f where f.user_id=expected_creator
        and f.factor_type='totp' and f.status='verified') then
    raise exception 'The expected original owner must be the sole owner with a verified authenticator' using errcode='42501';
  end if;
  insert into arnite_private.account_control_config(creator_id) values(expected_creator);
end;
$$;
revoke all on function arnite_private.bind_arnite_creator(uuid) from public, anon, authenticated, service_role;

-- Operator only; independent provider-hook verification is a documented prerequisite.
create function arnite_private.enable_account_control(expected_creator uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  lock table public.arnite_profiles in share row exclusive mode;
  if not exists (select 1 from arnite_private.account_control_config
       where singleton and creator_id=expected_creator and not enabled)
      or (select count(*) from public.arnite_profiles where role='owner') <> 1
      or not exists (select 1 from auth.mfa_factors f where f.user_id=expected_creator
        and f.factor_type='totp' and f.status='verified') then
    raise exception 'Creator binding and recovery readiness are required' using errcode='42501';
  end if;
  drop index public.arnite_single_owner;
  update arnite_private.account_control_config set enabled=true where singleton;
end;
$$;
revoke all on function arnite_private.enable_account_control(uuid) from public, anon, authenticated, service_role;

-- Protect the bound creator independently of which application route writes roles.
-- Before activation, keep the prior protection for the original (single) owner.
create or replace function arnite_private.protect_owner()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  creator uuid;
  controls_active boolean;
begin
  select creator_id, enabled into creator,controls_active from arnite_private.account_control_config where singleton;
  if old.id=creator or (not coalesce(controls_active,false) and old.role='owner') then
    if tg_op='DELETE' or new.id is distinct from old.id or new.role is distinct from 'owner' then
      raise insufficient_privilege using message='The original creator cannot be changed or deleted';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function arnite_private.protect_owner() from public, anon, authenticated, service_role;

create function arnite_private.account_is_restricted(target uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from arnite_private.account_restrictions r
    where r.account_id=target and (r.status='banned' or
      (r.status='suspended' and r.expires_at > statement_timestamp())));
$$;
revoke all on function arnite_private.account_is_restricted(uuid) from public, anon, authenticated, service_role;

create function arnite_private.live_arnite_session(caller uuid, claims jsonb)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare sid text := claims->>'session_id';
begin
  if caller is null or claims->>'sub' is distinct from caller::text
      or claims->>'role' is distinct from 'authenticated' or claims->>'is_anonymous'='true'
      or claims->>'client_id' is not null or sid is null
      or sid !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return null; end if;
  if not exists (select 1 from auth.sessions s where s.id=sid::uuid and s.user_id=caller
      and (s.not_after is null or s.not_after > statement_timestamp())) then return null; end if;
  return sid::uuid;
end;
$$;
revoke all on function arnite_private.live_arnite_session(uuid,jsonb) from public, anon, authenticated, service_role;

create function arnite_private.actor_account_available()
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare caller uuid := auth.uid();
begin
  if caller is null then return false; end if;
  -- Keep a cleared/expired marker: an old revoked JWT must not become usable
  -- after lifting a restriction. A fresh Auth session is always needed.
  if not exists (select 1 from arnite_private.account_restrictions where account_id=caller) then return true; end if;
  return not arnite_private.account_is_restricted(caller)
    and arnite_private.live_arnite_session(caller,auth.jwt()) is not null;
end;
$$;
revoke all on function arnite_private.actor_account_available() from public, anon, authenticated, service_role;
grant execute on function arnite_private.actor_account_available() to authenticated;

create or replace function arnite_private.account_policy_allows_access()
returns boolean language sql stable security definer set search_path = '' as $$
  select arnite_private.actor_account_available() and exists (
    select 1 from arnite_private.account_policy_config c
    where not c.enforce_account_access or exists (
      select 1 from public.arnite_account_acknowledgments a
      where a.user_id=(select auth.uid()) and a.policy_version=c.current_version
    )
  );
$$;
create or replace function arnite_private.my_role()
returns text language sql stable security definer set search_path = '' as $$
  select p.role from public.arnite_profiles p where p.id=auth.uid() and arnite_private.actor_account_available();
$$;
create or replace function arnite_private.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(arnite_private.my_role() in ('owner','admin'),false);
$$;
create policy arnite_account_not_restricted_profile on public.arnite_profiles
  as restrictive for select to authenticated using ((select arnite_private.actor_account_available()));
create policy arnite_account_not_restricted_terms on public.arnite_account_acknowledgments
  as restrictive for all to authenticated using ((select arnite_private.actor_account_available()))
  with check ((select arnite_private.actor_account_available()));

-- Configure this hook only in the isolated Auth project first. The return shape
-- is the provider's SQL hook contract. Do not change claims or disclose reasons.
create function arnite_private.enforce_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare actor_text text := event->>'user_id';
begin
  if actor_text is null or actor_text !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    return jsonb_build_object('error',jsonb_build_object('http_code',403,'message','This account cannot access Arnite right now.'));
  end if;
  if arnite_private.account_is_restricted(actor_text::uuid) then
    return jsonb_build_object('error',jsonb_build_object('http_code',403,'message','This account cannot access Arnite right now.'));
  end if;
  return event;
end;
$$;
revoke all on function arnite_private.enforce_access_token_hook(jsonb) from public, anon, authenticated, service_role;
create function public.arnite_account_access_token_hook(event jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select arnite_private.enforce_access_token_hook(event);
$$;
revoke all on function public.arnite_account_access_token_hook(jsonb) from public, anon, authenticated, service_role;
do $grants$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname='supabase_auth_admin') then
    grant usage on schema arnite_private to supabase_auth_admin;
    grant execute on function arnite_private.enforce_access_token_hook(jsonb),
      public.arnite_account_access_token_hook(jsonb) to supabase_auth_admin;
  end if;
end;
$grants$;

create function arnite_private.require_recent_account_control_totp(caller uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  claims jsonb := auth.jwt();
  sid uuid := arnite_private.live_arnite_session(caller,claims);
  proof bigint;
  now_seconds bigint := floor(extract(epoch from statement_timestamp()))::bigint;
begin
  select max(case when jsonb_typeof(e.value->'timestamp')='number'
      and e.value->>'timestamp' ~ '^[0-9]{1,10}$' then (e.value->>'timestamp')::bigint end)
    into proof from jsonb_array_elements(case when jsonb_typeof(claims->'amr')='array'
      then claims->'amr' else '[]'::jsonb end) e where e.value->>'method'='totp';
  if sid is null or claims->>'aal' is distinct from 'aal2' or proof is null
      or proof<now_seconds-300 or proof>now_seconds+10 then
    raise sqlstate 'PT428' using message='Verify with your authenticator before changing another account';
  end if;
  perform 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
    where s.id=sid and s.user_id=caller and s.aal='aal2'
      and (s.not_after is null or s.not_after>statement_timestamp())
      and f.status='verified' and f.factor_type='totp' for share of s,f;
  if not found then raise sqlstate 'PT428' using message='Verify with your authenticator before changing another account'; end if;
end;
$$;
revoke all on function arnite_private.require_recent_account_control_totp(uuid) from public, anon, authenticated, service_role;

create function arnite_private.account_control_roles(target uuid, operation text, new_role text default null)
returns table(caller uuid, target_role text)
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  creator uuid;
  locked_target_role text;
  ordinary constant text[] := array['commenter','viewer'];
begin
  if not coalesce(arnite_private.my_role() in ('owner','admin'),false) then raise insufficient_privilege; end if;
  -- Serialize mutations before acquiring per-account locks to avoid cross-owner deadlocks.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:account-control'));
  if not arnite_private.account_policy_allows_access() or target is null or target=actor then
    raise insufficient_privilege using message='You cannot change this account';
  end if;
  select creator_id into creator from arnite_private.account_control_config where singleton and enabled;
  if creator is null then raise sqlstate 'PT503' using message='Account controls are not enabled'; end if;
  if target=creator then raise insufficient_privilege using message='The original creator is protected'; end if;
  select p.role into actor_role from public.arnite_profiles p where p.id=actor for share;
  select p.role into locked_target_role from public.arnite_profiles p where p.id=target for update;
  if actor_role is null or locked_target_role is null or actor_role not in ('owner','admin')
      or ((locked_target_role='owner' or coalesce(new_role='owner',false)) and actor<>creator)
      or (actor_role='admin' and (not(locked_target_role=any(ordinary))
        or (operation='role' and not(new_role=any(ordinary))))) then
    raise insufficient_privilege using message='You cannot change this account';
  end if;
  perform arnite_private.require_recent_account_control_totp(actor);
  return query select actor,locked_target_role;
end;
$$;
revoke all on function arnite_private.account_control_roles(uuid,text,text) from public, anon, authenticated, service_role;

create trigger arnite_rate_limit_account_restrictions before insert or update on arnite_private.account_restrictions
  for each row execute function arnite_private.limit_write('account-control','12');

create function arnite_private.restrict_account(p_target uuid, p_operation text, p_hours integer default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid;
  until_at timestamptz;
begin
  if p_operation is null or p_operation not in ('suspended','banned','cleared')
      or (p_operation='suspended' and (p_hours is null or p_hours not between 1 and 8760))
      or (p_operation<>'suspended' and p_hours is not null) then
    raise invalid_parameter_value using message='Choose a valid account action and duration';
  end if;
  select c.caller into actor from arnite_private.account_control_roles(p_target,'restriction') c;
  if p_operation='suspended' then until_at := statement_timestamp() + make_interval(hours=>p_hours); end if;
  if p_operation='cleared' and not exists (select 1 from arnite_private.account_restrictions r where r.account_id=p_target) then return; end if;
  insert into arnite_private.account_restrictions as old(account_id,status,expires_at)
    values(p_target,p_operation,until_at)
    on conflict(account_id) do update set status=excluded.status,expires_at=excluded.expires_at
    where (old.status,old.expires_at) is distinct from (excluded.status,excluded.expires_at);
  if not found then return; end if;
  insert into arnite_private.account_control_events(actor_id,target_id,action,expires_at)
    values(actor,p_target,p_operation,until_at);
  if p_operation<>'cleared' then
    -- Supabase owns these tables; the checked session FKs cascade refresh tokens
    -- and MFA method references. No Auth factor or account data is deleted.
    delete from auth.sessions s where s.user_id=p_target;
    delete from arnite_private.push_subscriptions s where s.user_id=p_target;
  end if;
end;
$$;
revoke all on function arnite_private.restrict_account(uuid,text,integer) from public, anon, authenticated, service_role;
grant execute on function arnite_private.restrict_account(uuid,text,integer) to authenticated;
create function public.arnite_restrict_account(p_target uuid, p_operation text, p_hours integer default null)
returns void language sql security invoker set search_path = '' as $$
  select arnite_private.restrict_account(p_target,p_operation,p_hours);
$$;
revoke all on function public.arnite_restrict_account(uuid,text,integer) from public, anon, authenticated, service_role;
grant execute on function public.arnite_restrict_account(uuid,text,integer) to authenticated;

-- Both current public role endpoints still share this setter. Preserve prior
-- single-owner behavior until activation and do not widen unmerged role PRs.
create or replace function arnite_private.set_role(target uuid,new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  target_role text;
  enabled boolean := exists(select 1 from arnite_private.account_control_config c where c.singleton and c.enabled);
begin
  if not arnite_private.account_policy_allows_access() or target is null or target=actor then
    raise insufficient_privilege using message='You cannot change this account';
  end if;
  if new_role is null or new_role not in ('owner','admin','moderator','commenter','viewer') then
    raise invalid_parameter_value using message='Choose a valid role';
  end if;
  if enabled then
    select c.caller,c.target_role into actor,target_role from arnite_private.account_control_roles(target,'role',new_role) c;
    if new_role='owner' and arnite_private.account_is_restricted(target) then
      raise insufficient_privilege using message='Lift the account restriction before delegating ownership';
    end if;
  else
    if new_role='owner' then raise sqlstate 'PT503' using message='Delegated ownership is not enabled'; end if;
    select p.role into actor_role from public.arnite_profiles p where p.id=actor for share;
    select p.role into target_role from public.arnite_profiles p where p.id=target for update;
    if actor_role is null or actor_role not in ('owner','admin') or target_role is null or target_role='owner'
        or (actor_role='admin' and target_role='admin') then
      raise insufficient_privilege using message='You cannot change this account';
    end if;
  end if;
  if new_role is distinct from target_role then
    update public.arnite_profiles p set role=new_role where p.id=target;
    if enabled then
      insert into arnite_private.account_control_events(actor_id,target_id,action,old_role,new_role)
        values(actor,target,'role_changed',target_role,new_role);
    end if;
  end if;
end;
$$;

create function arnite_private.account_control_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text := arnite_private.my_role();
  creator uuid;
begin
  if actor is null or actor_role is null or actor_role not in ('owner','admin') or not arnite_private.account_policy_allows_access() then
    raise insufficient_privilege;
  end if;
  select c.creator_id into creator from arnite_private.account_control_config c where c.singleton and c.enabled;
  if creator is null then return jsonb_build_object('enabled',false); end if;
  return jsonb_build_object('enabled',true,'creator',actor=creator,
    'restrictions',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select r.account_id as id, r.status, r.expires_at
      from arnite_private.account_restrictions r join public.arnite_profiles p on p.id=r.account_id
      where arnite_private.account_is_restricted(p.id) and p.id<>actor and p.id<>creator
        and (actor=creator or (actor_role='owner' and p.role<>'owner') or
          (actor_role='admin' and p.role in ('commenter','viewer')))
      order by p.created_at desc,p.id limit 200
    ) x),'[]'::jsonb));
end;
$$;
revoke all on function arnite_private.account_control_status() from public, anon, authenticated, service_role;
grant execute on function arnite_private.account_control_status() to authenticated;
create function public.arnite_account_control_status()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select arnite_private.account_control_status();
$$;
revoke all on function public.arnite_account_control_status() from public, anon, authenticated, service_role;
grant execute on function public.arnite_account_control_status() to authenticated;
create or replace function arnite_private.owner_notification_activity()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
begin
  if not arnite_private.actor_account_available() or not exists (
    select 1 from public.arnite_profiles p
    join public.arnite_account_acknowledgments a on a.user_id=p.id
    join arnite_private.account_policy_config c on c.current_version=a.policy_version
    where p.id=caller and p.role='owner'
  ) then
    raise insufficient_privilege using message='Only the acknowledged owner can view notification activity';
  end if;
  return (
    with recent_campaigns as (
      select c.id,c.category,c.approved_at,c.expires_at from arnite_newsletter.campaigns c
      where c.owner_id=caller and c.approved_at >= statement_timestamp() - interval '30 days'
      order by c.approved_at desc,c.id limit 25
    ), email_activity as (
      select c.id sort_id,c.category as channel,c.approved_at as at,
        case when x.pending>0 and c.expires_at<=statement_timestamp() then 'ended_pending'
          when x.attempted=0 and x.pending>0 then 'approved'
          when x.pending>0 then 'in_progress' else 'recorded' end as state,
        x.attempted,x.accepted,x.failed,x.skipped,x.pending,null::integer as expired,null::integer as cleanup_failed
      from recent_campaigns c
      cross join lateral (
        select (count(*) filter(where d.attempts>0))::integer as attempted,
          (count(*) filter(where d.state='accepted'))::integer as accepted,
          (count(*) filter(where d.state='failed'))::integer as failed,
          (count(*) filter(where d.state='skipped'))::integer as skipped,
          (count(*) filter(where d.state in ('pending','leased')))::integer as pending
        from arnite_newsletter.deliveries d where d.campaign_id=c.id
      ) x
    ), push_activity as (
      select p.request_id as sort_id,'browser'::text as channel,p.started_at as at,
        case when p.result_at is null then 'unconfirmed' else 'recorded' end as state,
        p.attempted,p.accepted,p.failed,null::integer as skipped,null::integer as pending,p.expired,p.cleanup_failures as cleanup_failed
      from arnite_private.push_activity p
      where p.started_at >= statement_timestamp() - interval '30 days'
      order by p.started_at desc,p.request_id limit 25
    ), recent as (
      select * from push_activity
      union all
      select * from email_activity
      order by at desc,sort_id limit 25
    )
    select coalesce(jsonb_agg(to_jsonb(item)-'sort_id' order by item.at desc,item.sort_id),'[]'::jsonb) from recent item
  );
end;
$$;

-- Restrict the known Arnite cover bucket only; don't touch other projects' buckets.
do $storage$
begin
  if to_regclass('storage.objects') is not null then
    execute 'create policy arnite_moderation_cover_storage on storage.objects as restrictive for all to authenticated
      using (bucket_id<>''arnite-blog-covers'' or (select arnite_private.actor_account_available()))
      with check (bucket_id<>''arnite-blog-covers'' or (select arnite_private.actor_account_available()))';
  end if;
end;
$storage$;
-- Keep the existing server-only write paths behind the same restriction even
-- when called by an in-flight older deployment. No subscriber state is exposed.
create function arnite_private.assert_service_account_not_restricted(actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  -- Share this advisory lock with moderation writes so a post-ban claim cannot pass.
  perform pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtext('arnite:account-control'));
  if arnite_private.account_is_restricted(actor) then raise insufficient_privilege; end if;
end;
$$;
revoke all on function arnite_private.assert_service_account_not_restricted(uuid) from public, anon, authenticated, service_role;
-- Newsletter dispatch is invoker-security. Keep the service-only bridge narrow:
-- do not grant the service role usage on the entire private schema.
create function public.arnite_assert_newsletter_actor_available(actor uuid)
returns void language sql security definer set search_path = '' as $$
  select arnite_private.assert_service_account_not_restricted(actor);
$$;
revoke all on function public.arnite_assert_newsletter_actor_available(uuid) from public, anon, authenticated, service_role;
grant execute on function public.arnite_assert_newsletter_actor_available(uuid) to service_role;

create or replace function public.arnite_claim_push_broadcast(actor uuid, request_id uuid)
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

create or replace function public.arnite_push_subscription(actor uuid, operation text, address text, public_key text default null, secret text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  attempted_at timestamptz := statement_timestamp();
begin
  if actor is null or address is null or char_length(address) not between 30 and 2048 then
    raise exception 'Invalid subscription request' using errcode = '22023';
  end if;
  if operation = 'remove' then
    delete from arnite_private.push_subscriptions where endpoint = address and user_id = actor;
    return false;
  end if;
  if operation = 'status' then
    return exists (select 1 from arnite_private.push_subscriptions where endpoint = address and user_id = actor);
  end if;
  perform arnite_private.assert_service_account_not_restricted(actor);
  if operation is distinct from 'add' or not exists (
    select 1 from public.arnite_account_acknowledgments a join arnite_private.account_policy_config c
      on a.policy_version = c.current_version where a.user_id = actor
  ) then
    raise exception 'Review the account policies before subscribing' using errcode = '42501';
  end if;

  insert into arnite_private.write_limits as existing (user_id, action, window_start, request_count)
  values (actor, 'browser-push-subscribe', attempted_at, 1)
  on conflict (user_id, action) do update
  set request_count = case when existing.window_start <= attempted_at - interval '1 minute' then 1 else existing.request_count + 1 end,
      window_start = case when existing.window_start <= attempted_at - interval '1 minute' then attempted_at else existing.window_start end
  where existing.window_start <= attempted_at - interval '1 minute' or existing.request_count < 6;
  if not found then raise sqlstate 'PT429' using message = 'Too many requests'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:push:subscribe'));
  if exists (select 1 from arnite_private.push_subscriptions where endpoint = address and user_id <> actor) then
    raise sqlstate 'PT409' using message = 'Browser subscription already registered';
  end if;
  if not exists (select 1 from arnite_private.push_subscriptions where endpoint = address and user_id = actor)
     and ((select count(*) from arnite_private.push_subscriptions where user_id = actor) >= 4
       or (select count(*) from arnite_private.push_subscriptions) >= 64) then
    raise sqlstate 'PT409' using message = 'Subscription limit reached';
  end if;
  insert into arnite_private.push_subscriptions (endpoint, user_id, p256dh, auth_secret)
  values (address, actor, public_key, secret)
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth_secret = excluded.auth_secret, subscribed_at = statement_timestamp()
  where arnite_private.push_subscriptions.user_id = actor;
  return true;
end;
$$;

create or replace function public.arnite_newsletter_dispatch(action text, args jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $function$
declare
  member arnite_newsletter.members%rowtype;
  campaign arnite_newsletter.campaigns%rowtype;
  delivery arnite_newsletter.deliveries%rowtype;
  actor uuid;
  requested_id uuid;
  now_at timestamptz := statement_timestamp();
  changed integer;
  rate_key text;
  rate_limit integer;
  n integer;
  alerts boolean;
  news boolean;
  report jsonb;
  post_title text;
  post_summary text;
begin
  if action in ('prepare','campaigns','status','approve','claim','finish','prune') then
    actor := (args->>'actor')::uuid;
    -- Finish only records the outcome of an already-issued delivery lease.
    if action <> 'finish' then perform public.arnite_assert_newsletter_actor_available(actor); end if;
    if not exists (select 1 from public.arnite_profiles p where p.id = actor and p.role = 'owner') then
      raise insufficient_privilege using message = 'Owner authorization required';
    end if;
  end if;

  if action = 'subscribe' then
    -- Apply the three limits before touching email state. Keys are HMACs where personal.
    foreach rate_key in array array['subscribe-global', args->>'ip_key', args->>'email_key'] loop
      if rate_key is null or length(rate_key) > 80 then raise invalid_parameter_value; end if;
      rate_limit := case when rate_key = 'subscribe-global' then 80 when rate_key like 'ip:%' then 6 else 3 end;
      insert into arnite_newsletter.rate as r(key,window_start,hits) values(rate_key,now_at,1)
      on conflict(key) do update set
        window_start = case when r.window_start <= now_at - interval '1 hour' then now_at else r.window_start end,
        hits = case when r.window_start <= now_at - interval '1 hour' then 1 else r.hits+1 end
      where r.window_start <= now_at - interval '1 hour' or r.hits < rate_limit
      returning hits into n;
      if n is null then return '{"queued":false}'::jsonb; end if;
    end loop;
    delete from arnite_newsletter.rate where window_start < now_at - interval '2 hours';
    news := coalesce((args->>'newsletter')::boolean,false);
    alerts := coalesce((args->>'post_alerts')::boolean,false);
    if not news and not alerts then raise invalid_parameter_value; end if;
    insert into arnite_newsletter.members as m
      (email,pending_hash,pending_until,pending_newsletter,pending_post_alerts,pending_notice)
    values (args->>'email',args->>'hash',now_at + interval '48 hours',news,alerts,'email-opt-in-2026-12-14')
    on conflict(email) do update set
      pending_hash=excluded.pending_hash, pending_until=excluded.pending_until,
      pending_newsletter=excluded.pending_newsletter, pending_post_alerts=excluded.pending_post_alerts,
      pending_notice=excluded.pending_notice, last_requested=now_at
    where m.pending_hash is null or m.last_requested <= now_at - interval '30 minutes'
    returning m.id into requested_id;
    return jsonb_build_object('queued',requested_id is not null);
  elsif action = 'cancel_token' then
    update arnite_newsletter.members set pending_hash=null,pending_until=null,
      pending_newsletter=false,pending_post_alerts=false,pending_notice=null
    where pending_hash = args->>'hash';
    return '{}'::jsonb;
  elsif action = 'confirm' then
    update arnite_newsletter.members m set
      newsletter=(m.newsletter or m.pending_newsletter), post_alerts=(m.post_alerts or m.pending_post_alerts),
      newsletter_at=case when m.pending_newsletter and not m.newsletter then now_at else m.newsletter_at end,
      post_alerts_at=case when m.pending_post_alerts and not m.post_alerts then now_at else m.post_alerts_at end,
      newsletter_notice=case when m.pending_newsletter and not m.newsletter then m.pending_notice else m.newsletter_notice end,
      post_alerts_notice=case when m.pending_post_alerts and not m.post_alerts then m.pending_notice else m.post_alerts_notice end,
      changed_at=now_at,
      pending_hash=null, pending_until=null, pending_newsletter=false,pending_post_alerts=false,pending_notice=null
    where m.pending_hash=args->>'hash' and m.pending_until>now_at
    returning * into member;
    if not found then return null; end if;
    return jsonb_build_object('id',member.id,'newsletter',member.newsletter,'post_alerts',member.post_alerts);
  elsif action in ('preferences','withdraw','one_click') then
    requested_id := (args->>'id')::uuid;
    if action = 'preferences' then
      select * into member from arnite_newsletter.members where id=requested_id;
    else
      news := coalesce((args->>'stop_newsletter')::boolean,false) or action = 'one_click';
      alerts := coalesce((args->>'stop_alerts')::boolean,false) or action = 'one_click';
      update arnite_newsletter.members m set newsletter=m.newsletter and not news,
        post_alerts=m.post_alerts and not alerts, pending_hash=null, pending_until=null,
        pending_newsletter=false,pending_post_alerts=false,pending_notice=null,
        changed_at=case when (m.newsletter and news) or (m.post_alerts and alerts) then now_at else m.changed_at end
      where id=requested_id returning * into member;
    end if;
    if not found then return null; end if;
    return jsonb_build_object('newsletter',member.newsletter,'post_alerts',member.post_alerts);
  elsif action = 'prune' then
    delete from arnite_newsletter.members
    where not newsletter and not post_alerts
      and (pending_until is null or pending_until < now_at)
      and greatest(changed_at,last_requested) < now_at - interval '30 days';
    get diagnostics changed=row_count;
    delete from arnite_newsletter.rate where window_start < now_at - interval '2 hours';
    delete from arnite_newsletter.campaigns where expires_at < now_at - interval '90 days';
    return jsonb_build_object('removed',changed);
  elsif action = 'prepare' then
    if args->>'category' = 'post_alerts' then
      requested_id := (args->>'post_id')::uuid;
      select left(regexp_replace(p.title, '[[:cntrl:]]', ' ', 'g'), 120),p.summary into post_title,post_summary from public.arnite_posts p where p.id=requested_id and p.published=true;
      if not found then return null; end if;
    else
      post_title := args->>'subject'; post_summary := args->>'message';
    end if;
    insert into arnite_newsletter.campaigns(owner_id,category,post_id,subject,message,sender,postal)
    values(actor,args->>'category',requested_id,post_title,post_summary,args->>'sender',args->>'postal')
    returning * into campaign;
    insert into arnite_newsletter.deliveries(campaign_id,member_id,consent_at)
    select campaign.id,m.id,case when campaign.category='newsletter' then m.newsletter_at else m.post_alerts_at end
    from arnite_newsletter.members m
    where case when campaign.category='newsletter' then m.newsletter else m.post_alerts end;
    get diagnostics changed=row_count;
    return to_jsonb(campaign) || jsonb_build_object('total',changed);
  elsif action = 'campaigns' then
    select coalesce(jsonb_agg(to_jsonb(recent)),'[]'::jsonb) into report from (
      select c.id,c.category,c.subject,c.approved_at,c.expires_at,c.created_at,
        (select count(*) from arnite_newsletter.deliveries d where d.campaign_id=c.id and d.state in ('pending','leased')) as pending
      from arnite_newsletter.campaigns c where c.owner_id=actor order by c.created_at desc limit 15
    ) recent;
    return report;
  elsif action in ('status','approve','claim','finish') then
    requested_id := (args->>'campaign_id')::uuid;
    select * into campaign from arnite_newsletter.campaigns c where c.id=requested_id and c.owner_id=actor;
    if not found then return null; end if;
    if action='status' then
      select jsonb_build_object(
        'total',count(*),
        'pending',count(*) filter(where d.state in ('pending','leased')),
        'accepted',count(*) filter(where d.state='accepted'),
        'skipped',count(*) filter(where d.state='skipped'),
        'failed',count(*) filter(where d.state='failed'),
        'next_retry',min(d.retry_at) filter(where d.state='pending'),
        'expired',campaign.expires_at <= now_at) into report
      from arnite_newsletter.deliveries d where d.campaign_id=campaign.id;
      return to_jsonb(campaign) || report;
    elsif action='approve' then
      if campaign.expires_at <= now_at then return null; end if;
      if campaign.category='post_alerts' and not exists (select 1 from public.arnite_posts where id=campaign.post_id and published) then return null; end if;
      update arnite_newsletter.campaigns c set approved_at=coalesce(c.approved_at,now_at)
      where c.id=campaign.id returning * into campaign;
      return to_jsonb(campaign);
    elsif action='claim' then
      if campaign.expires_at<=now_at or campaign.approved_at is null then return null; end if;
      if campaign.category='post_alerts' and not exists(select 1 from public.arnite_posts where id=campaign.post_id and published) then return null; end if;
      -- Serialize a single live claim per campaign, update state and return one record.
      perform 1 from arnite_newsletter.campaigns c where c.id=campaign.id for update;
      if exists (select 1 from arnite_newsletter.deliveries d where d.campaign_id=campaign.id and d.state='leased' and d.lease_until>now_at) then return null; end if;
      update arnite_newsletter.deliveries d set state='failed',lease_id=null,lease_until=null
        where d.campaign_id=campaign.id and d.state='leased' and d.lease_until<=now_at and d.attempts>=5;
      update arnite_newsletter.deliveries d set state='skipped',lease_id=null,lease_until=null
        where d.campaign_id=campaign.id and (d.state='pending' or (d.state='leased' and d.lease_until<=now_at))
          and not exists (select 1 from arnite_newsletter.members m where m.id=d.member_id and
            (case when campaign.category='newsletter' then m.newsletter and m.newsletter_at=d.consent_at
            else m.post_alerts and m.post_alerts_at=d.consent_at end));
      select d.* into delivery from arnite_newsletter.deliveries d
        where d.campaign_id=campaign.id and d.attempts<5
          and ((d.state='pending' and d.retry_at<=now_at) or (d.state='leased' and d.lease_until<=now_at))
        order by d.retry_at,d.id limit 1 for update skip locked;
      if not found then return null; end if;
      select * into member from arnite_newsletter.members m where m.id=delivery.member_id
        and (case when campaign.category='newsletter' then m.newsletter and m.newsletter_at=delivery.consent_at
            else m.post_alerts and m.post_alerts_at=delivery.consent_at end);
      if not found then
        update arnite_newsletter.deliveries set state='skipped' where id=delivery.id;
        return null;
      end if;
      update arnite_newsletter.deliveries d set
        state='leased',lease_id=gen_random_uuid(),lease_until=now_at + interval '20 seconds',attempts=d.attempts+1
      where d.id=delivery.id returning * into delivery;
      return jsonb_build_object('id',delivery.id,'lease_id',delivery.lease_id,'email',member.email,'member_id',member.id);
    else
      update arnite_newsletter.deliveries d set
        state=case when args->>'provider_id' is not null then 'accepted'
            when args->>'permanent'='true' or d.attempts>=5 then 'failed' else 'pending' end,
        lease_id=null, lease_until=null,
        provider_id=left(args->>'provider_id',150),
        retry_at=now_at + least(d.attempts,5) * interval '1 minute'
      where d.campaign_id=campaign.id and d.id=(args->>'delivery_id')::uuid
        and d.state='leased' and d.lease_id=(args->>'lease_id')::uuid;
      get diagnostics changed=row_count;
      return jsonb_build_object('recorded',changed=1);
    end if;
  end if;
  raise invalid_parameter_value using message='Unknown action';
end
$function$;

commit;
