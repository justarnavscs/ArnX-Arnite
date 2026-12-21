-- Stage strict private-data session checks without activating them.
begin;
create table arnite_private.private_session_rollout (
  singleton boolean primary key default true check (singleton),
  enforce_verified_session boolean not null default false
);
insert into arnite_private.private_session_rollout(singleton) values(true);
alter table arnite_private.private_session_rollout enable row level security;
revoke all on arnite_private.private_session_rollout from public, anon, authenticated, service_role;

-- PostgREST already verifies the JWT; additionally check authenticated identity,
-- provider-confirmed email and the matching, currently live session row. A signed
-- but revoked JWT must not be enough. No claim from editable user metadata is used.
create function arnite_private.verified_browser_session()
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
  return exists (
    select 1 from auth.sessions s join auth.users u on u.id=s.user_id
    where s.id=sid::uuid and s.user_id=actor
      and (s.not_after is null or s.not_after > statement_timestamp())
      and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
  );
end;
$$;
revoke all on function arnite_private.verified_browser_session() from public, anon, authenticated, service_role;

create function arnite_private.private_data_session_allowed()
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then return false; end if;
  if (select enforce_verified_session from arnite_private.private_session_rollout where singleton) is false then return true; end if;
  return arnite_private.verified_browser_session();
end;
$$;
revoke all on function arnite_private.private_data_session_allowed() from public, anon, authenticated, service_role;
grant execute on function arnite_private.private_data_session_allowed() to authenticated;

create function arnite_private.matches_verified_api_session(expected_actor uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select expected_actor is not null and expected_actor=auth.uid() and arnite_private.verified_browser_session();
$$;
revoke all on function arnite_private.matches_verified_api_session(uuid) from public, anon, authenticated, service_role;
grant execute on function arnite_private.matches_verified_api_session(uuid) to authenticated;
create function public.arnite_verified_api_session(expected_actor uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select coalesce(arnite_private.matches_verified_api_session(expected_actor),false);
$$;
revoke all on function public.arnite_verified_api_session(uuid) from public, anon, authenticated, service_role;
grant execute on function public.arnite_verified_api_session(uuid) to authenticated;

-- Existing public pages remain public. This does not affect GoTrue's sign-in,
-- signup, mail confirmation, OAuth redirect, password-reset or mail opt-out.
create or replace function arnite_private.account_policy_allows_access()
returns boolean language sql stable security definer set search_path = '' as $$
  select arnite_private.private_data_session_allowed() and exists (
    select 1 from arnite_private.account_policy_config c
    where not c.enforce_account_access or exists (
      select 1 from public.arnite_account_acknowledgments a
      where a.user_id=(select auth.uid()) and a.policy_version=c.current_version
    )
  );
$$;
create or replace function arnite_private.my_role()
returns text language sql stable security definer set search_path = '' as $$
  select p.role from public.arnite_profiles p where p.id=auth.uid() and arnite_private.private_data_session_allowed();
$$;
create or replace function arnite_private.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(arnite_private.my_role() in ('owner','admin'),false);
$$;
create policy arnite_live_session_private_profiles on public.arnite_profiles
  as restrictive for select to authenticated using ((select arnite_private.private_data_session_allowed()));
create policy arnite_live_session_private_terms on public.arnite_account_acknowledgments
  as restrictive for all to authenticated using ((select arnite_private.private_data_session_allowed()))
  with check ((select arnite_private.private_data_session_allowed()));

do $storage$
begin
  if to_regclass('storage.objects') is not null then
    execute 'create policy arnite_live_session_blog_cover_storage on storage.objects as restrictive for all to authenticated
      using (bucket_id<>''arnite-blog-covers'' or (select arnite_private.private_data_session_allowed()))
      with check (bucket_id<>''arnite-blog-covers'' or (select arnite_private.private_data_session_allowed()))';
  end if;
end;
$storage$;

create or replace function arnite_private.owner_notification_activity()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
begin
  if not arnite_private.private_data_session_allowed() or not exists (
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

create or replace function arnite_private.security_activity(p_expected_user_id uuid, p_site_wide boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  claims jsonb := auth.jwt();
  current_session text := claims->>'session_id';
  caller_role text;
begin
  if not arnite_private.private_data_session_allowed() or caller is null or p_expected_user_id is distinct from caller or p_site_wide is null
     or claims->>'is_anonymous' = 'true'
     or current_session is null
     or current_session !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise insufficient_privilege using message = 'Security activity is unavailable for this session';
  end if;
  if not exists (
    select 1 from auth.sessions s where s.id = current_session::uuid and s.user_id = caller
      and (s.not_after is null or s.not_after > statement_timestamp())
  ) then
    raise insufficient_privilege using message = 'Security activity is unavailable for this session';
  end if;
  select p.role into caller_role
  from public.arnite_profiles p
  join arnite_private.account_policy_config cfg on cfg.singleton
  join public.arnite_account_acknowledgments a on a.user_id = p.id and a.policy_version = cfg.current_version
  where p.id = caller;
  if caller_role is null or (p_site_wide and caller_role <> 'owner') then
    raise insufficient_privilege using message = 'Security activity is unavailable for this session';
  end if;

  return (
    select coalesce(jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object('at', e.at, 'kind', e.kind, 'account_ref', e.account_ref))
      order by e.at desc, e.sort_id desc
    ), '[]'::jsonb)
    from (
      select l.created_at as at, l.id as sort_id, l.payload->>'action' as kind,
        case when p_site_wide then left(encode(sha256(convert_to('arnite-audit-account:v1:' || actor.id::text, 'UTF8')), 'hex'), 12) end account_ref
      from auth.audit_log_entries l
      join public.arnite_profiles actor on actor.id::text = l.payload->>'actor_id'
      where l.instance_id = '00000000-0000-0000-0000-000000000000'::uuid
        and l.created_at >= statement_timestamp() - interval '30 days'
        and l.created_at <= statement_timestamp()
        and (p_site_wide or actor.id = caller)
        and l.payload->>'action' in (
          'login', 'logout', 'user_signedup', 'user_recovery_requested', 'user_updated_password',
          'identity_linked', 'identity_unlinked', 'factor_in_progress', 'factor_unenrolled',
          'verification_attempted', 'passkey_created', 'passkey_deleted'
        )
      order by l.created_at desc, l.id desc
      limit 50
    ) e
  );
end;
$$;

commit;
