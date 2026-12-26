-- Forward-only exact v2 capacity migration; never auto-enable photos or mutate original files.
begin;
-- Same lock order as the avatar operation: block new admissions while checking/backfilling.
select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:general-native-moderation'));
lock table arnite_private.avatar_files in access exclusive mode;
do $preflight$
declare current_source text;
begin
  select prosrc into current_source from pg_catalog.pg_proc
    where oid='public.arnite_avatar_operation(uuid,uuid,text,uuid)'::regprocedure;
  if current_source is distinct from $baseline$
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
    if not found then raise exception 'Photo removal burst limit' using errcode='PT429'; end if;
  end if;
  if operation = 'start' then
    update arnite_private.avatar_files
      set state = 'retired', writer_session = null, cleanup_after = ts + interval '15 minutes'
      where owner_id = actor and state = 'pending' and created_at <= ts - interval '2 minutes';
    if exists (select 1 from arnite_private.avatar_files where owner_id = actor and state = 'pending') then
      raise exception 'Photo change already open' using errcode = 'PT409';
    end if;
    select a.* into existing from arnite_private.avatar_usage a where a.owner_id = actor;
    if found and existing.utc_day = day_utc and existing.attempts >= 10 then
      raise exception 'Photo account daily upload limit' using errcode = 'PT429';
    end if;
    -- Each processing reservation (including a malformed raster or failed
    -- encode) consumes the daily and separately bounded burst allowance.
    -- Cancellation/failed decode never refunds either counter.
    insert into arnite_private.write_limits as lim(user_id,action,window_start,request_count)
      values(actor,'avatar_replace_burst',ts,1)
      on conflict on constraint write_limits_pkey do update set
        request_count=case when lim.window_start <= ts-interval '2 minutes' then 1 else lim.request_count+1 end,
        window_start=case when lim.window_start <= ts-interval '2 minutes' then ts else lim.window_start end
      where lim.window_start <= ts-interval '2 minutes' or lim.request_count < 4;
    if not found then raise exception 'Photo upload burst limit' using errcode='PT429'; end if;
    insert into arnite_private.avatar_site_usage as usage(utc_day,attempts) values(day_utc,1)
      on conflict (singleton) do update set
        attempts = case when usage.utc_day = excluded.utc_day then usage.attempts + 1 else 1 end,
        utc_day = excluded.utc_day
      where usage.utc_day <> excluded.utc_day or usage.attempts < 30;
    if not found then raise exception 'Photo site daily upload limit' using errcode = 'PT429'; end if;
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
$baseline$ then
    raise exception 'Avatar capacity proposal does not match current operation body';
  end if;
  if exists(select 1 from pg_catalog.pg_attribute where attrelid='arnite_private.avatar_files'::regclass and attname='storage_reserved_bytes' and not attisdropped) then
    raise exception 'Avatar capacity reservation already exists';
  end if;
  if (select count(distinct owner_id) from arnite_private.avatar_files where state in ('ready','pending')) > 1800
     or (select count(*)::bigint*50000 from arnite_private.avatar_files)>900000000 then
    raise exception 'Avatar existing reservation exceeds safe capacity';
  end if;
end;
$preflight$;
-- All previously admitted objects were bounded by the old 50 KB cap. Preserve
-- them, and conservatively charge each pending/retired/ready mapping that still exists.
alter table arnite_private.avatar_files add column storage_reserved_bytes integer not null default 50000
  check(storage_reserved_bytes between 20 and 500000);
alter table arnite_private.avatar_files alter column storage_reserved_bytes set default 500000;
create or replace function public.arnite_avatar_operation(actor uuid, browser_session uuid, operation text, candidate uuid default null)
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
    if not found then raise exception 'Photo removal burst limit' using errcode='PT429'; end if;
  end if;
  if operation = 'start' then
    update arnite_private.avatar_files
      set state = 'retired', writer_session = null, cleanup_after = ts + interval '15 minutes'
      where owner_id = actor and state = 'pending' and created_at <= ts - interval '2 minutes';
    if exists (select 1 from arnite_private.avatar_files where owner_id = actor and state = 'pending') then
      raise exception 'Photo change already open' using errcode = 'PT409';
    end if;
    select a.* into existing from arnite_private.avatar_usage a where a.owner_id = actor;
    if found and existing.utc_day = day_utc and existing.attempts >= 10 then
      raise exception 'Photo account daily upload limit' using errcode = 'PT429';
    end if;
    -- Each processing reservation (including a malformed raster or failed
    -- encode) consumes the daily and separately bounded burst allowance.
    -- Cancellation/failed decode never refunds either counter.
    insert into arnite_private.write_limits as lim(user_id,action,window_start,request_count)
      values(actor,'avatar_replace_burst',ts,1)
      on conflict on constraint write_limits_pkey do update set
        request_count=case when lim.window_start <= ts-interval '2 minutes' then 1 else lim.request_count+1 end,
        window_start=case when lim.window_start <= ts-interval '2 minutes' then ts else lim.window_start end
      where lim.window_start <= ts-interval '2 minutes' or lim.request_count < 4;
    if not found then raise exception 'Photo upload burst limit' using errcode='PT429'; end if;
    insert into arnite_private.avatar_site_usage as usage(utc_day,attempts) values(day_utc,1)
      on conflict (singleton) do update set
        attempts = case when usage.utc_day = excluded.utc_day then usage.attempts + 1 else 1 end,
        utc_day = excluded.utc_day
      where usage.utc_day <> excluded.utc_day or usage.attempts < 30;
    if not found then raise exception 'Photo site daily upload limit' using errcode = 'PT429'; end if;
    -- The shared site quota row locks this check so parallel writers cannot overrun it.
    if (select count(*) from arnite_private.avatar_files) >= 2000 then
      raise exception 'Photo capacity reached' using errcode = 'PT429';
    end if;
    -- Reserve one distinct active account before external storage, including pending uploads.
    -- Existing global transaction lock and the shared site quota-row lock serialize admissions.
    if not exists (select 1 from arnite_private.avatar_files where owner_id=actor and state in ('ready','pending'))
      and (select count(distinct owner_id) from arnite_private.avatar_files where state in ('ready','pending')) >= 1800 then
      raise exception 'Photo capacity reached' using errcode = 'PT429';
    end if;
    -- Every reference, even retired/failed writes, retains its conservative byte reservation
    -- until exact cleanup acknowledges deletion. Incoming 500 KB is reserved before Blob put.
    if coalesce((select sum(storage_reserved_bytes::bigint) from arnite_private.avatar_files),0) > 899500000 then
      raise exception 'Photo capacity reached' using errcode = 'PT429';
    end if;
    insert into arnite_private.avatar_usage as usage(owner_id,utc_day,attempts,last_attempt) values(actor,day_utc,1,ts)
      on conflict (owner_id) do update set
        attempts = case when usage.utc_day = excluded.utc_day then usage.attempts + 1 else 1 end,
        utc_day = excluded.utc_day, last_attempt = excluded.last_attempt;
    insert into arnite_private.avatar_files(owner_id,writer_session,state,storage_reserved_bytes) values(actor,browser_session,'pending',500000)
      returning object_id into candidate;
    return jsonb_build_object('object',candidate,'reservedBytes',500000);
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
commit;
