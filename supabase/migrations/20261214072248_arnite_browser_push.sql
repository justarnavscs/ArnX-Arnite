-- Only the server can access raw browser routing capabilities or this outbox guard.
create table arnite_private.push_subscriptions (
  endpoint text primary key check (char_length(endpoint) between 30 and 2048),
  user_id uuid not null references public.arnite_profiles(id) on delete cascade,
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth_secret text not null check (auth_secret ~ '^[A-Za-z0-9_-]{22}$'),
  subscribed_at timestamptz not null default statement_timestamp()
);
create index arnite_push_by_user on arnite_private.push_subscriptions(user_id);
create table arnite_private.push_broadcasts (
  id uuid primary key,
  created_at timestamptz not null default statement_timestamp()
);
alter table arnite_private.push_subscriptions enable row level security;
alter table arnite_private.push_broadcasts enable row level security;
revoke all on arnite_private.push_subscriptions, arnite_private.push_broadcasts from public, anon, authenticated;

create function public.arnite_push_subscription(actor uuid, operation text, address text, public_key text default null, secret text default null)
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

create function public.arnite_claim_push_broadcast(actor uuid, request_id uuid)
returns table(endpoint text, p256dh text, auth_secret text)
language plpgsql security definer set search_path = '' as $$
begin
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

create function public.arnite_prune_push_subscription(address text, public_key text, secret text)
returns void language sql security definer set search_path = '' as $$
  delete from arnite_private.push_subscriptions where endpoint = address and p256dh = public_key and auth_secret = secret;
$$;

revoke all on function public.arnite_push_subscription(uuid,text,text,text,text),
  public.arnite_claim_push_broadcast(uuid,uuid), public.arnite_prune_push_subscription(text,text,text)
from public, anon, authenticated, service_role;
grant execute on function public.arnite_push_subscription(uuid,text,text,text,text),
  public.arnite_claim_push_broadcast(uuid,uuid), public.arnite_prune_push_subscription(text,text,text)
to service_role;
