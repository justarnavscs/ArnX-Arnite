-- Sanitized operational observations, not a second delivery queue.
-- No historical reconstruction from the old short-lived push guard.
create table arnite_private.push_activity (
  request_id uuid primary key,
  started_at timestamptz not null,
  result_at timestamptz,
  attempted integer,
  accepted integer,
  expired integer,
  failed integer,
  cleanup_failures integer,
  check (
    (result_at is null and attempted is null and accepted is null and expired is null
      and failed is null and cleanup_failures is null)
    or
    (result_at is not null and result_at >= started_at and attempted is not null and accepted is not null
      and expired is not null and failed is not null and cleanup_failures is not null
      and attempted between 0 and 64 and accepted between 0 and 64 and expired between 0 and 64
      and failed between 0 and 64 and cleanup_failures between 0 and expired
      and attempted = accepted + expired + failed)
  )
);
create index arnite_push_activity_recent on arnite_private.push_activity(started_at desc);
alter table arnite_private.push_activity enable row level security;
revoke all on arnite_private.push_activity from public, anon, authenticated, service_role;

-- This attaches to the existing successful claim; it never creates or retries a claim.
create function arnite_private.record_push_claim()
returns trigger language plpgsql set search_path = '' as $$
begin
  delete from arnite_private.push_activity where started_at < statement_timestamp() - interval '30 days';
  insert into arnite_private.push_activity(request_id,started_at)
  values (new.id,new.created_at) on conflict (request_id) do nothing;
  return new;
exception when others then
  -- Observability failures must not roll back the existing duplicate guard.
  return new;
end;
$$;
revoke all on function arnite_private.record_push_claim() from public, anon, authenticated, service_role;
create trigger arnite_observe_push_claim after insert on arnite_private.push_broadcasts
for each row execute function arnite_private.record_push_claim();

-- Service-role callers need only this fixed result method, not table access.
create function public.arnite_record_push_activity(
  actor uuid, request_id uuid, attempted_count integer, accepted_count integer,
  expired_count integer, failed_count integer, cleanup_count integer
)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.arnite_profiles p
    join public.arnite_account_acknowledgments a on a.user_id=p.id
    join arnite_private.account_policy_config c on c.current_version=a.policy_version
    where p.id=actor and p.role='owner'
  ) then
    raise insufficient_privilege using message='Only the acknowledged owner can record results';
  end if;
  update arnite_private.push_activity p set
    result_at=statement_timestamp(), attempted=attempted_count, accepted=accepted_count,
    expired=expired_count, failed=failed_count, cleanup_failures=cleanup_count
  where p.request_id=arnite_record_push_activity.request_id and p.result_at is null
    and p.started_at > statement_timestamp() - interval '1 hour';
  return found;
end;
$$;
revoke all on function public.arnite_record_push_activity(uuid,uuid,integer,integer,integer,integer,integer)
from public, anon, authenticated, service_role;
grant execute on function public.arnite_record_push_activity(uuid,uuid,integer,integer,integer,integer,integer) to service_role;

-- Keep privilege elevation in the unexposed schema. The public wrapper is invoker-only.
create function arnite_private.owner_notification_activity()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
begin
  if not exists (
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
revoke all on function arnite_private.owner_notification_activity() from public, anon, authenticated, service_role;
grant execute on function arnite_private.owner_notification_activity() to authenticated;

create function public.arnite_owner_notification_activity()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select arnite_private.owner_notification_activity()
$$;
revoke all on function public.arnite_owner_notification_activity() from public, anon, authenticated, service_role;
grant execute on function public.arnite_owner_notification_activity() to authenticated;
