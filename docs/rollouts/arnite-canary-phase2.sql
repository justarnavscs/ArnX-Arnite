-- STANDALONE phase 2 proposal, isolated test only. Requires phase1 SQL and the pre-moderation baseline.
-- It must not be applied with the previously denied migration family.
begin;
do $guard$
begin
 if to_regclass('arnite_private.account_control_config') is not null
 or to_regprocedure('public.arnite_account_access_token_hook(jsonb)') is not null
 or to_regclass('arnite_private.canary_phase1_config') is null then raise insufficient_privilege; end if;
end;
$guard$;

create table arnite_private.canary_phase2_rollout(singleton boolean primary key default true check(singleton),enabled boolean not null default false);
insert into arnite_private.canary_phase2_rollout(singleton) values(true);
create table arnite_private.canary_phase2_state(
 account_id uuid primary key references arnite_private.canary_phase1_targets(account_id) on delete restrict,
 status text not null check(status in ('pending_restrict','suspended','banned','pending_clear','cleared')),
 request_id uuid not null unique,
 operation text not null check(operation in ('suspended','banned','cleared')),
 expires_at timestamptz,
 check((status='suspended' and expires_at is not null) or (status<>'suspended' and expires_at is null))
);
create table arnite_private.canary_phase2_events(request_id uuid primary key, actor_id uuid not null, target_id uuid not null,
 operation text not null check(operation in ('suspended','banned','cleared')), phase text not null check(phase in ('prepared','confirmed')),
 at timestamptz not null default statement_timestamp());
alter table arnite_private.canary_phase2_rollout enable row level security;
alter table arnite_private.canary_phase2_state enable row level security;
alter table arnite_private.canary_phase2_events enable row level security;
revoke all on arnite_private.canary_phase2_rollout,arnite_private.canary_phase2_state,arnite_private.canary_phase2_events from public,anon,authenticated,service_role;

-- Existing RLS predicates remain unchanged. Noncanary identities immediately return true.
create function arnite_private.canary_phase2_access()
returns boolean language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); rec arnite_private.canary_phase2_state%rowtype; claims jsonb:=auth.jwt(); sid text:=claims->>'session_id';
begin
 if actor is null or not exists(select 1 from arnite_private.canary_phase1_targets where account_id=actor) then return true; end if;
 select * into rec from arnite_private.canary_phase2_state where account_id=actor;
 if not found then return true; end if;
 if rec.status in ('pending_restrict','banned','pending_clear') or (rec.status='suspended' and rec.expires_at>statement_timestamp()) then return false; end if;
 if claims->>'sub' is distinct from actor::text or claims->>'role' is distinct from 'authenticated'
   or claims->>'is_anonymous'='true' or claims->>'client_id' is not null
   or sid is null or sid !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return false; end if;
 return exists(select 1 from auth.sessions s join auth.users u on u.id=s.user_id where s.id=sid::uuid and s.user_id=actor
    and (s.not_after is null or s.not_after>statement_timestamp()) and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=statement_timestamp()));
end;
$$;
revoke all on function arnite_private.canary_phase2_access() from public,anon,authenticated,service_role;
grant execute on function arnite_private.canary_phase2_access() to authenticated;

-- Targeted additive restrictive policies on identified Arnite browser tables; no existing policy replaced.
create policy arnite_phase2_canary_profiles on public.arnite_profiles as restrictive for all to authenticated using ((select arnite_private.canary_phase2_access())) with check ((select arnite_private.canary_phase2_access()));
create policy arnite_phase2_canary_ack on public.arnite_account_acknowledgments as restrictive for all to authenticated using ((select arnite_private.canary_phase2_access())) with check ((select arnite_private.canary_phase2_access()));
create policy arnite_phase2_canary_posts on public.arnite_posts as restrictive for all to authenticated using ((select arnite_private.canary_phase2_access())) with check ((select arnite_private.canary_phase2_access()));
create policy arnite_phase2_canary_comments on public.arnite_comments as restrictive for all to authenticated using ((select arnite_private.canary_phase2_access())) with check ((select arnite_private.canary_phase2_access()));
create policy arnite_phase2_canary_likes on public.arnite_likes as restrictive for all to authenticated using ((select arnite_private.canary_phase2_access())) with check ((select arnite_private.canary_phase2_access()));
create policy arnite_phase2_canary_site on public.arnite_site_versions as restrictive for all to authenticated using ((select arnite_private.canary_phase2_access())) with check ((select arnite_private.canary_phase2_access()));
do $storage$
begin
 if to_regclass('storage.objects') is not null then execute 'create policy arnite_phase2_canary_cover on storage.objects as restrictive for all to authenticated using(bucket_id<>''arnite-blog-covers'' or (select arnite_private.canary_phase2_access())) with check(bucket_id<>''arnite-blog-covers'' or (select arnite_private.canary_phase2_access()))'; end if;
end;
$storage$;

create function arnite_private.activate_canary_phase2(expected_creator uuid) returns void language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from arnite_private.canary_phase1_config c join public.arnite_profiles p on p.id=c.creator_id where c.singleton and c.creator_id=expected_creator and p.role='owner')
 or (select count(*) from arnite_private.canary_phase1_targets)<>3 then raise insufficient_privilege; end if;
 update arnite_private.canary_phase2_rollout set enabled=true where singleton and not enabled;
 if not found then raise insufficient_privilege; end if;
end;
$$;
revoke all on function arnite_private.activate_canary_phase2(uuid) from public,anon,authenticated,service_role;

-- Called only by verified service endpoint with signed, server-decoded session ID/TOTP timestamp.
create function arnite_private.canary_phase2_authorize(actor uuid,session_ref uuid,proof bigint,target uuid)
returns void language plpgsql security definer set search_path='' as $$
declare epoch bigint:=floor(extract(epoch from statement_timestamp()))::bigint;
begin
 if not exists(select 1 from arnite_private.canary_phase2_rollout where singleton and enabled) or (select count(*) from arnite_private.canary_phase1_targets)<>3 then raise sqlstate 'PT503'; end if;
 if actor is null or target is null or actor=target
   or not exists(select 1 from arnite_private.canary_phase1_config c join public.arnite_profiles p on p.id=c.creator_id
       join arnite_private.account_policy_config cfg on cfg.singleton
       join public.arnite_account_acknowledgments a on a.user_id=p.id and a.policy_version=cfg.current_version
       where c.singleton and c.creator_id=actor and p.role='owner')
   or not exists(select 1 from arnite_private.canary_phase1_targets c join public.arnite_profiles p on p.id=c.account_id where c.account_id=target and p.role<>'owner')
 then raise insufficient_privilege; end if;
 if proof is null or proof<epoch-300 or proof>epoch+10 then raise sqlstate 'PT428'; end if;
 perform 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
 join auth.users u on u.id=s.user_id where s.id=session_ref and s.user_id=actor and s.aal='aal2'
 and (s.not_after is null or s.not_after>statement_timestamp()) and u.email_confirmed_at is not null and u.deleted_at is null
 and f.factor_type='totp' and f.status='verified' for share of s,f;
 if not found then raise sqlstate 'PT428'; end if;
end;
$$;
revoke all on function arnite_private.canary_phase2_authorize(uuid,uuid,bigint,uuid) from public,anon,authenticated,service_role;

create function public.arnite_canary_phase2_begin(actor uuid,session_ref uuid,proof bigint,target uuid,action text,hours integer,request_id uuid)
returns text language plpgsql security definer set search_path='' as $$
declare prior arnite_private.canary_phase2_state%rowtype; pending text;
begin
 if request_id is null or action is null or action not in ('suspended','banned','cleared')
  or (action='suspended' and (hours is null or hours not between 1 and 720))
  or (action<>'suspended' and hours is not null) then raise invalid_parameter_value; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:canary-phase2'));
 perform arnite_private.canary_phase2_authorize(actor,session_ref,proof,target);
 if (select count(*) from arnite_private.canary_phase2_events e where e.actor_id=actor and e.at>statement_timestamp()-interval '1 minute')>=12 then raise sqlstate 'PT429'; end if;
 if exists(select 1 from arnite_private.canary_phase2_events e where e.request_id=arnite_canary_phase2_begin.request_id) then raise sqlstate 'PT409'; end if;
 select * into prior from arnite_private.canary_phase2_state s where s.account_id=target for update;
 if found and prior.status like 'pending_%' then raise sqlstate 'PT409' using message='Previous change requires operator reconciliation'; end if;
 if action='cleared' and (not found or prior.status='cleared') then raise sqlstate 'PT409'; end if;
 pending:=case when action='cleared' then 'pending_clear' else 'pending_restrict' end;
 insert into arnite_private.canary_phase2_state(account_id,status,request_id,operation) values(target,pending,request_id,action)
 on conflict(account_id) do update set status=excluded.status,request_id=excluded.request_id,operation=excluded.operation,expires_at=null;
 insert into arnite_private.canary_phase2_events values(request_id,actor,target,action,'prepared');
 -- Session revocation is exact synthetic UUID only; native Admin ban follows after this commits.
 delete from auth.sessions s where s.user_id=target;
 return pending;
end;
$$;
revoke all on function public.arnite_canary_phase2_begin(uuid,uuid,bigint,uuid,text,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.arnite_canary_phase2_begin(uuid,uuid,bigint,uuid,text,integer,uuid) to service_role;

create function public.arnite_canary_phase2_finish(actor uuid,session_ref uuid,proof bigint,target uuid,request_id uuid,provider_banned_until timestamptz)
returns text language plpgsql security definer set search_path='' as $$
declare prior arnite_private.canary_phase2_state%rowtype;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:canary-phase2'));
 perform arnite_private.canary_phase2_authorize(actor,session_ref,proof,target);
 select * into prior from arnite_private.canary_phase2_state s where s.account_id=target and s.request_id=arnite_canary_phase2_finish.request_id for update;
 if not found or prior.status not in ('pending_restrict','pending_clear') then raise sqlstate 'PT409'; end if;
 if prior.operation='cleared' and provider_banned_until is not null and provider_banned_until>statement_timestamp() then raise insufficient_privilege; end if;
 if prior.operation<>'cleared' and (provider_banned_until is null or provider_banned_until<=statement_timestamp()) then raise insufficient_privilege; end if;
 -- Auth provider state is confirmed against the actual managed row, not only the supplied response.
 if not exists(select 1 from auth.users u where u.id=target and
   case when prior.operation='cleared' then (u.banned_until is null or u.banned_until<=statement_timestamp())
    else u.banned_until>statement_timestamp() and abs(extract(epoch from u.banned_until-provider_banned_until))<2 end)
 then raise insufficient_privilege; end if;
 delete from auth.sessions s where s.user_id=target;
 update arnite_private.canary_phase2_state s set status=prior.operation,expires_at=case when prior.operation='suspended' then provider_banned_until else null end where s.account_id=target;
 update arnite_private.canary_phase2_events e set phase='confirmed' where e.request_id=arnite_canary_phase2_finish.request_id and e.actor_id=actor and e.target_id=target;
 if not found then raise insufficient_privilege; end if;
 return prior.operation;
end;
$$;
revoke all on function public.arnite_canary_phase2_finish(uuid,uuid,bigint,uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.arnite_canary_phase2_finish(uuid,uuid,bigint,uuid,uuid,timestamptz) to service_role;

-- Service-only check: existing service routes authenticate first with GoTrue getUser;
-- this check additionally blocks the exact pending/restricted canary, even if native ban failed.
create function public.arnite_canary_phase2_actor_allowed(actor uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select actor is not null and not exists(
   select 1 from arnite_private.canary_phase1_targets c join arnite_private.canary_phase2_state s on s.account_id=c.account_id
   where c.account_id=actor and (s.status in ('pending_restrict','pending_clear','banned')
     or (s.status='suspended' and s.expires_at>statement_timestamp()))
 );
$$;
revoke all on function public.arnite_canary_phase2_actor_allowed(uuid) from public,anon,authenticated,service_role;
grant execute on function public.arnite_canary_phase2_actor_allowed(uuid) to service_role;

-- Narrow public wrapper only: existing private permission function stays byte-identical.
-- Production preflight must verify arnite_private is not exposed through Data API.
create or replace function public.arnite_security_activity(p_expected_user_id uuid,p_site_wide boolean)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
begin
 if not arnite_private.canary_phase2_access() then raise insufficient_privilege; end if;
 return arnite_private.security_activity(p_expected_user_id,p_site_wide);
end;
$$;

-- The public phase1 readiness RPC remains hard-disabled. This isolated proposal intentionally does not wire production UI.
commit;
