-- Private Blob rollout candidate; requires the exact deployed general native moderation schema. Not an automatic migration.
begin;
create table arnite_private.avatar_files (
  object_id uuid primary key default gen_random_uuid(),
  owner_id uuid references public.arnite_profiles (id) on delete set null,
  writer_session uuid,
  state text not null check (state in ('pending', 'ready', 'retired')),
  created_at timestamptz not null default clock_timestamp(),
  cleanup_after timestamptz,
  cleanup_claim uuid,
  cleanup_claim_until timestamptz,
  check ((cleanup_claim is null) = (cleanup_claim_until is null)),
  check ((state = 'retired') = (cleanup_after is not null)),
  check ((state = 'pending') = (writer_session is not null))
);
create unique index arnite_avatar_active on arnite_private.avatar_files (owner_id) where state = 'ready';
create unique index arnite_avatar_pending on arnite_private.avatar_files (owner_id) where state = 'pending';
create index arnite_avatar_cleanup on arnite_private.avatar_files (state,cleanup_after,created_at);
alter table arnite_private.avatar_files enable row level security;
revoke all on arnite_private.avatar_files from public, anon, authenticated, service_role;

create table arnite_private.avatar_usage (
  owner_id uuid primary key references public.arnite_profiles (id) on delete cascade,
  utc_day date not null,
  attempts integer not null check (attempts between 1 and 3),
  last_attempt timestamptz not null
);
create table arnite_private.avatar_site_usage (
  singleton boolean primary key default true check (singleton),
  utc_day date not null,
  attempts integer not null check (attempts between 1 and 30)
);
-- One daily cron claim globally; targeted retirement cleanup remains separate.
create table arnite_private.avatar_cleanup_budget (
  singleton boolean primary key default true check (singleton),
  utc_day date not null
);
alter table arnite_private.avatar_cleanup_budget enable row level security;
revoke all on arnite_private.avatar_cleanup_budget from public, anon, authenticated, service_role;
create table arnite_private.avatar_read_usage (
  owner_id uuid primary key references public.arnite_profiles(id) on delete cascade,
  utc_day date not null,
  reads integer not null check (reads between 1 and 10)
);
create table arnite_private.avatar_site_reads (
  singleton boolean primary key default true check (singleton),
  utc_day date not null,
  reads integer not null check (reads between 1 and 200)
);
alter table arnite_private.avatar_read_usage enable row level security;
alter table arnite_private.avatar_site_reads enable row level security;
revoke all on arnite_private.avatar_read_usage, arnite_private.avatar_site_reads from public, anon, authenticated, service_role;
alter table arnite_private.avatar_usage enable row level security;
alter table arnite_private.avatar_site_usage enable row level security;
revoke all on arnite_private.avatar_usage, arnite_private.avatar_site_usage from public, anon, authenticated, service_role;

create function arnite_private.avatar_can_access(actor uuid, browser_session uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from auth.sessions s
    join auth.users u on u.id = s.user_id
    join public.arnite_profiles p on p.id = s.user_id
    join public.arnite_account_acknowledgments a on a.user_id = s.user_id
    join arnite_private.account_policy_config c on c.current_version = a.policy_version
    where s.user_id = actor and s.id = browser_session and s.oauth_client_id is null
      and p.email = u.email
      and not exists (
        select 1 from arnite_private.general_moderation_targets m
        where m.account_id=actor and
          (m.status in ('pending_restrict','pending_clear','banned') or
           (m.status='suspended' and m.expires_at > statement_timestamp()))
      )
      and (s.not_after is null or s.not_after > statement_timestamp())
      and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
  );
$$;
revoke all on function arnite_private.avatar_can_access(uuid,uuid) from public, anon, authenticated, service_role;

create function public.arnite_avatar_operation(actor uuid, browser_session uuid, operation text, candidate uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ts timestamptz := clock_timestamp();
  day_utc date := (ts at time zone 'UTC')::date;
  previous uuid;
  existing arnite_private.avatar_usage%rowtype;
begin
  if operation is null or operation not in ('read','read_check','start','finish','cancel','remove') then
    raise exception 'Unknown photo action' using errcode = '22023';
  end if;
  -- Existing general-native moderation prepares/finishes under this transaction lock.
  -- Use the same lock for photo claims and post-delivery authorization checks;
  -- do not modify any existing moderation function, policy or trigger.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:general-native-moderation'));
  if not arnite_private.avatar_can_access(actor,browser_session) then
    raise exception 'Photo access unavailable' using errcode = '42501';
  end if;
  if operation in ('read','read_check') then
    select f.object_id into previous from arnite_private.avatar_files f where f.owner_id = actor and f.state = 'ready';
    if previous is null or operation = 'read_check' then
      return jsonb_build_object('object',previous);
    end if;
    -- Only a metered Blob read consumes this allowance; post-delivery private DB
    -- re-checks and withdrawal do not. Denial returns initials, not private bytes.
    insert into arnite_private.avatar_read_usage as usage(owner_id,utc_day,reads) values(actor,day_utc,1)
      on conflict(owner_id) do update set reads=case when usage.utc_day=excluded.utc_day then usage.reads+1 else 1 end,
        utc_day=excluded.utc_day
      where usage.utc_day<>excluded.utc_day or usage.reads<10;
    if not found then
      return jsonb_build_object('object',null,'photoPresent',true,'temporarilyUnavailable',true);
    end if;
    insert into arnite_private.avatar_site_reads as usage(utc_day,reads) values(day_utc,1)
      on conflict(singleton) do update set reads=case when usage.utc_day=excluded.utc_day then usage.reads+1 else 1 end,
        utc_day=excluded.utc_day
      where usage.utc_day<>excluded.utc_day or usage.reads<200;
    if not found then
      return jsonb_build_object('object',null,'photoPresent',true,'temporarilyUnavailable',true);
    end if;
    return jsonb_build_object('object',previous);
  end if;
  -- Serialize writes by the profile record, including remove vs. finish.
  perform 1 from public.arnite_profiles p where p.id = actor for update;
  if not found or not arnite_private.avatar_can_access(actor,browser_session) then
    raise exception 'Photo access unavailable' using errcode = '42501';
  end if;
  if operation = 'remove' then
    -- Withdrawal stays independent of upload quota; bound repeated remove attempts.
    insert into arnite_private.write_limits as lim(user_id,action,window_start,request_count)
      values(actor,'avatar_remove',ts,1)
      on conflict on constraint write_limits_pkey do update set
        request_count=case when lim.window_start <= ts-interval '1 minute' then 1 else lim.request_count+1 end,
        window_start=case when lim.window_start <= ts-interval '1 minute' then ts else lim.window_start end
      where lim.window_start <= ts-interval '1 minute' or lim.request_count < 10;
    if not found then raise exception 'Photo limit reached' using errcode='PT429'; end if;
  end if;
  if operation = 'start' then
    update arnite_private.avatar_files
      set state = 'retired', writer_session = null, cleanup_after = ts + interval '15 minutes'
      where owner_id = actor and state = 'pending' and created_at <= ts - interval '2 minutes';
    if exists (select 1 from arnite_private.avatar_files where owner_id = actor and state = 'pending') then
      raise exception 'Photo change already open' using errcode = 'PT409';
    end if;
    select a.* into existing from arnite_private.avatar_usage a where a.owner_id = actor;
    if found and (existing.last_attempt > ts - interval '1 minute' or (existing.utc_day = day_utc and existing.attempts >= 3)) then
      raise exception 'Photo limit reached' using errcode = 'PT429';
    end if;
    insert into arnite_private.avatar_site_usage as usage(utc_day,attempts) values(day_utc,1)
      on conflict (singleton) do update set
        attempts = case when usage.utc_day = excluded.utc_day then usage.attempts + 1 else 1 end,
        utc_day = excluded.utc_day
      where usage.utc_day <> excluded.utc_day or usage.attempts < 30;
    if not found then raise exception 'Photo limit reached' using errcode = 'PT429'; end if;
    -- The shared site quota row locks this check so parallel writers cannot overrun it.
    if (select count(*) from arnite_private.avatar_files) >= 2000 then
      raise exception 'Photo capacity reached' using errcode = 'PT429';
    end if;
    insert into arnite_private.avatar_usage as usage(owner_id,utc_day,attempts,last_attempt) values(actor,day_utc,1,ts)
      on conflict (owner_id) do update set
        attempts = case when usage.utc_day = excluded.utc_day then usage.attempts + 1 else 1 end,
        utc_day = excluded.utc_day, last_attempt = excluded.last_attempt;
    insert into arnite_private.avatar_files(owner_id,writer_session,state) values(actor,browser_session,'pending')
      returning object_id into candidate;
    return jsonb_build_object('object',candidate);
  end if;
  if operation = 'cancel' then
    update arnite_private.avatar_files set state='retired',writer_session=null,cleanup_after=ts + interval '15 minutes'
      where owner_id=actor and object_id=candidate and writer_session=browser_session and state='pending';
    return '{}'::jsonb;
  end if;
  -- Retried finish of the same still-current immutable object is idempotent.
  if operation = 'finish' and exists (select 1 from arnite_private.avatar_files
    where owner_id=actor and object_id=candidate and state='ready') then
    return jsonb_build_object('previous',null);
  end if;
  if operation = 'finish' and not exists (
    select 1 from arnite_private.avatar_files
      where owner_id=actor and object_id=candidate and writer_session=browser_session and state='pending'
        and created_at > ts - interval '2 minutes'
  ) then
    raise exception 'Photo change no longer open' using errcode = 'PT409';
  end if;
  update arnite_private.avatar_files set state='retired',cleanup_after=ts
    where owner_id=actor and state='ready' returning object_id into previous;
  if operation = 'finish' then
    update arnite_private.avatar_files set state='ready',writer_session=null where object_id=candidate;
  else
    update arnite_private.avatar_files set state='retired',writer_session=null,cleanup_after=ts + interval '15 minutes'
      where owner_id=actor and state='pending';
  end if;
  return jsonb_build_object('previous',previous);
end;
$$;
revoke all on function public.arnite_avatar_operation(uuid,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.arnite_avatar_operation(uuid,uuid,text,uuid) to service_role;

-- Called internally after a known commit, or by the authenticated daily job.
-- A random lease binds deletion acknowledgment to the exact claimed immutable
-- object. Unconfirmed or interrupted deletions remain eligible after expiry.
-- No object IDs or claim IDs come from a browser.
create function public.arnite_avatar_cleanup(operation text, candidate uuid default null, claim_ref uuid default null)
returns setof uuid language plpgsql security definer set search_path = '' as $$
declare
  ts timestamptz := clock_timestamp();
  day_utc date := (ts at time zone 'UTC')::date;
  claim_limit integer;
begin
  if claim_ref is null or operation is null or operation not in ('claim','claim_daily','ack')
    or (operation in ('claim','ack') and candidate is null)
    or (operation='claim_daily' and candidate is not null) then
    raise exception 'Unknown cleanup action' using errcode = '22023';
  end if;

  if operation in ('claim','claim_daily') then
    claim_limit := case when operation='claim_daily' then 60 else 1 end;
    if operation='claim_daily' then
      -- A daily retry or concurrent call cannot claim another full batch.
      -- The lease still expires so later days/targeted operations may retry.
      insert into arnite_private.avatar_cleanup_budget as budget(utc_day) values(day_utc)
        on conflict(singleton) do update set utc_day=excluded.utc_day
        where budget.utc_day<excluded.utc_day;
      if not found then return; end if;
    end if;
    return query
      with eligible as (
        select f.object_id from arnite_private.avatar_files f
        where (candidate is null or f.object_id=candidate)
          and (f.cleanup_claim_until is null or f.cleanup_claim_until <= ts)
          and (f.cleanup_after <= ts
            or ((f.owner_id is null or f.state='pending') and f.created_at < ts-interval '15 minutes'))
        order by f.created_at,f.object_id
        limit claim_limit for update skip locked
      )
      update arnite_private.avatar_files f
      set cleanup_claim=claim_ref,cleanup_claim_until=ts+interval '5 minutes'
      from eligible where f.object_id=eligible.object_id
      returning f.object_id;
  else
    -- A failed, late, unclaimed or wrong-lease ack never removes the row.
    return query delete from arnite_private.avatar_files f where f.object_id=candidate
      and f.cleanup_claim=claim_ref and f.cleanup_claim_until>ts
      and (f.cleanup_after <= ts
        or ((f.owner_id is null or f.state='pending') and f.created_at < ts-interval '15 minutes'))
      returning f.object_id;
  end if;
end;
$$;
revoke all on function public.arnite_avatar_cleanup(text,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.arnite_avatar_cleanup(text,uuid,uuid) to service_role;
commit;
