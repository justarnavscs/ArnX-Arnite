-- Private proposal. No collector, public writes, provider credentials, or role changes.
-- This singleton is populated ONLY by an authorized operational connector reading
-- the official Vercel project's visible Production / Last 7 Days aggregate totals.
create table arnite_private.traffic_analytics_snapshot (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  observed_at timestamptz,
  pageviews integer,
  visitors integer,
  check (
    (observed_at is null and pageviews is null and visitors is null) or
    (observed_at is not null and pg_catalog.isfinite(observed_at) and
      pageviews is not null and pageviews between 0 and 1000000000 and
      visitors is not null and visitors between 0 and pageviews)
  )
);
insert into arnite_private.traffic_analytics_snapshot(singleton) values(true);
alter table arnite_private.traffic_analytics_snapshot enable row level security;
revoke all on table arnite_private.traffic_analytics_snapshot from public,anon,authenticated,service_role;

-- Privileged database operator ONLY. No public wrapper, remote collector,
-- authenticated client write, or service-role grant. Delayed/replayed readings
-- cannot replace a newer verified aggregate, and no free-form text is persisted.
create function arnite_private.record_traffic_analytics_snapshot(
  observed_at timestamptz, pageviews integer, visitors integer
) returns boolean
language plpgsql security invoker set search_path='' as $$
declare changed integer;
begin
  if observed_at is null or not pg_catalog.isfinite(observed_at)
      or observed_at < statement_timestamp() - interval '10 minutes'
      or observed_at > statement_timestamp() + interval '30 seconds'
      or pageviews is null or pageviews < 0 or pageviews > 1000000000
      or visitors is null or visitors < 0 or visitors > pageviews
  then raise invalid_parameter_value using message='Invalid aggregate traffic snapshot'; end if;
  update arnite_private.traffic_analytics_snapshot s
    set observed_at=$1,pageviews=$2,visitors=$3
    where s.singleton and s.enabled and (s.observed_at is null or s.observed_at<$1);
  get diagnostics changed=row_count;
  return changed=1;
end $$;
revoke all on function arnite_private.record_traffic_analytics_snapshot(timestamptz,integer,integer) from public,anon,authenticated,service_role;

-- Original pinned Owner only. Reuse the already-installed private live-session
-- proof rather than granting any new role access or replacing a security helper.
create function arnite_private.owner_traffic_analytics_snapshot()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); snapshot jsonb;
begin
  if actor is null or not exists(
    select 1 from arnite_private.coowner_config c
    join public.arnite_profiles p on p.id=c.creator
    where c.singleton and c.creator=actor and p.role='owner'
  ) or arnite_private.account_policy_allows_access() is distinct from true then
    raise insufficient_privilege;
  end if;
  if arnite_private.coowner_live_proof(actor,false) is distinct from true then
    raise sqlstate 'PT428' using message='Verify an active owner authenticator';
  end if;
  select case when s.enabled then jsonb_build_object(
    'enabled',true,'window_days',7,'environment','production',
    'observed_at',s.observed_at,'pageviews',s.pageviews,'visitors',s.visitors
  ) else jsonb_build_object('enabled',false) end
  into snapshot from arnite_private.traffic_analytics_snapshot s where s.singleton;
  return coalesce(snapshot,jsonb_build_object('enabled',false));
end $$;
revoke all on function arnite_private.owner_traffic_analytics_snapshot() from public,anon,authenticated,service_role;
grant execute on function arnite_private.owner_traffic_analytics_snapshot() to authenticated;
create function public.arnite_owner_traffic_snapshot()
returns jsonb language sql stable security invoker set search_path='' as $$
select arnite_private.owner_traffic_analytics_snapshot()
$$;
revoke all on function public.arnite_owner_traffic_snapshot() from public,anon,authenticated,service_role;
grant execute on function public.arnite_owner_traffic_snapshot() to authenticated;
