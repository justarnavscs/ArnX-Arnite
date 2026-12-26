-- DRAFT ONLY. Do not apply or grant until blog-cover upload worker is implemented
-- and the provider round-trip / reconciliation tests pass. Application-owned schema
-- only; managed storage.objects is consulted read-only.
begin;
create table arnite_private.blog_cover_reservations (
  reservation_id uuid primary key,
  object_name text not null unique,
  expected_bytes integer not null check (expected_bytes between 1 and 180000),
  created_at timestamptz not null default now(),
  check (object_name = 'uploads/' || reservation_id::text || '.webp')
);
alter table arnite_private.blog_cover_reservations enable row level security;
revoke all on arnite_private.blog_cover_reservations from public, anon, authenticated, service_role;

create function arnite_private.reserve_blog_cover(p_id uuid, p_bytes integer)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_name text;
  v_existing arnite_private.blog_cover_reservations%rowtype;
  v_actual bigint;
  v_unknown bigint;
  v_pending bigint;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'blog_cover_quota_unavailable';
  end if;
  if p_id is null or p_bytes is null or p_bytes not between 1 and 180000 then
    raise exception 'blog_cover_invalid_size';
  end if;
  v_name := 'uploads/' || p_id::text || '.webp';
  perform pg_catalog.pg_advisory_xact_lock(20261226,101);
  select * into v_existing from arnite_private.blog_cover_reservations where reservation_id=p_id;
  if found then
    if v_existing.object_name<>v_name or v_existing.expected_bytes<>p_bytes then
      raise exception 'blog_cover_reservation_conflict';
    end if;
    return v_name;
  end if;
  if exists(select 1 from storage.objects where bucket_id='arnite-blog-covers' and name=v_name) then
    raise exception 'blog_cover_reservation_conflict';
  end if;
  -- Unknown, non-integral, or oversized metadata is fail-closed. No managed
  -- storage schema record is modified. Count all rows including any versions.
  select coalesce(sum(case when (metadata->>'size') ~ '^[0-9]{1,12}$'
                then (metadata->>'size')::bigint else 0 end),0),
      count(*) filter(where coalesce(metadata->>'size','') !~ '^[0-9]{1,12}$')
    into v_actual,v_unknown from storage.objects where bucket_id='arnite-blog-covers';
  if v_unknown>0 then raise exception 'blog_cover_quota_unavailable'; end if;
  select coalesce(sum(expected_bytes),0) into v_pending from arnite_private.blog_cover_reservations;
  -- Pending plus already-stored bytes may double-count an unconfirmed write;
  -- conservative until confirmation, never unsafe undercounting.
  if v_actual + v_pending + p_bytes > 100000000 then
    raise exception 'blog_cover_quota_full';
  end if;
  insert into arnite_private.blog_cover_reservations(reservation_id,object_name,expected_bytes)
    values(p_id,v_name,p_bytes);
  return v_name;
end;
$$;

create function arnite_private.confirm_blog_cover(p_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_existing arnite_private.blog_cover_reservations%rowtype;
  v_stored bigint;
  v_rows bigint;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'blog_cover_quota_unavailable';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(20261226,101);
  select * into v_existing from arnite_private.blog_cover_reservations where reservation_id=p_id;
  if not found then return false; end if;
  select count(*),max(case when (metadata->>'size') ~ '^[0-9]{1,12}$' then (metadata->>'size')::bigint else null end)
    into v_rows,v_stored from storage.objects where bucket_id='arnite-blog-covers' and name=v_existing.object_name;
  if v_rows<>1 or v_stored is distinct from v_existing.expected_bytes::bigint then
    raise exception 'blog_cover_quota_unavailable';
  end if;
  delete from arnite_private.blog_cover_reservations where reservation_id=p_id;
  return true;
end;
$$;
-- Nothing is callable from PostgREST, a browser, or even service_role by default.
revoke all on function arnite_private.reserve_blog_cover(uuid,integer) from public, anon, authenticated, service_role;
revoke all on function arnite_private.confirm_blog_cover(uuid) from public, anon, authenticated, service_role;
commit;
