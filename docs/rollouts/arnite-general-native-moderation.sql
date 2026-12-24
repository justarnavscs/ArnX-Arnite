-- Independent provider-native general moderation proposal. Not an automatic migration.
-- Does NOT modify existing Auth hooks, RLS policies, role/session helpers or canary scope.
-- This is provider-native sign-in restrictions + existing auth.sessions revocation only.
begin;
do $$ begin
 if to_regclass('arnite_private.general_moderation_config') is not null
 or not exists(select 1 from pg_constraint where contype='f' and conrelid='auth.refresh_tokens'::regclass and confrelid='auth.sessions'::regclass and confdeltype='c')
 or not exists(select 1 from pg_constraint where contype='f' and conrelid='auth.mfa_amr_claims'::regclass and confrelid='auth.sessions'::regclass and confdeltype='c')
 then raise exception 'General moderation prerequisites absent'; end if;
end $$;
create table arnite_private.general_moderation_config(singleton boolean primary key check(singleton),creator_id uuid not null,enabled boolean not null default false);
create table arnite_private.general_moderation_targets(account_id uuid primary key,status text not null check(status in ('pending_restrict','pending_clear','banned','suspended','cleared')),request_id uuid unique not null,expires_at timestamptz,check((status='suspended')=(expires_at is not null)));
create table arnite_private.general_moderation_audit(request_id uuid primary key,actor_id uuid not null,target_id uuid not null,operation text not null check(operation in ('banned','suspended','cleared')),hours integer,previous_status text,phase text not null check(phase in ('prepared','confirmed')),requested_at timestamptz not null default statement_timestamp(),confirmed_at timestamptz,check((operation='suspended' and hours between 1 and 720) or (operation<>'suspended' and hours is null)));
alter table arnite_private.general_moderation_config enable row level security;
alter table arnite_private.general_moderation_targets enable row level security;
alter table arnite_private.general_moderation_audit enable row level security;
revoke all on arnite_private.general_moderation_config,arnite_private.general_moderation_targets,arnite_private.general_moderation_audit from public,anon,authenticated,service_role;

-- FK-independent permanent creator identity, verified against existing owner and Auth rows each operation.
create function arnite_private.general_moderation_creator_ok(actor uuid) returns boolean language sql stable security definer set search_path='' as $$
 select actor is not null and (select count(*) from public.arnite_profiles where role='owner')=1 and exists(
 select 1 from public.arnite_profiles p join auth.users u on u.id=p.id
 join auth.mfa_factors f on f.user_id=p.id and f.factor_type='totp' and f.status='verified'
 join public.arnite_account_acknowledgments a on a.user_id=p.id
 join arnite_private.account_policy_config c on c.singleton and c.current_version=a.policy_version
 where p.id=actor and p.role='owner' and u.email_confirmed_at is not null and u.deleted_at is null
 and (u.banned_until is null or u.banned_until<=statement_timestamp()))
$$;
revoke all on function arnite_private.general_moderation_creator_ok(uuid) from public,anon,authenticated,service_role;
create function arnite_private.prepare_general_moderation(expected_creator uuid) returns void language plpgsql security invoker set search_path='' as $$
begin
 if not arnite_private.general_moderation_creator_ok(expected_creator) or exists(select 1 from arnite_private.general_moderation_config)
 then raise insufficient_privilege; end if;
 insert into arnite_private.general_moderation_config(singleton,creator_id) values(true,expected_creator);
end;
$$;
revoke all on function arnite_private.prepare_general_moderation(uuid) from public,anon,authenticated,service_role;
create function arnite_private.activate_general_moderation(expected_creator uuid) returns void language plpgsql security invoker set search_path='' as $$
begin
 if not arnite_private.general_moderation_creator_ok(expected_creator) or not exists(select 1 from pg_trigger where tgrelid='public.arnite_profiles'::regclass and tgname='arnite_general_moderation_promotion_guard' and tgenabled in ('O','A')) then raise insufficient_privilege; end if;
 update arnite_private.general_moderation_config set enabled=true where singleton and creator_id=expected_creator and not enabled;
 if not found then raise insufficient_privilege; end if;
end;
$$;
revoke all on function arnite_private.activate_general_moderation(uuid) from public,anon,authenticated,service_role;

create function arnite_private.general_moderation_owner_session(actor uuid,session_ref uuid,proof bigint default null,require_totp boolean default true) returns void language plpgsql security definer set search_path='' as $$
declare epoch bigint:=floor(extract(epoch from statement_timestamp()))::bigint;
begin
 if not exists(select 1 from arnite_private.general_moderation_config c where singleton and enabled and creator_id=actor)
 or not exists(select 1 from pg_trigger where tgrelid='public.arnite_profiles'::regclass and tgname='arnite_general_moderation_promotion_guard' and tgenabled in ('O','A') and tgfoid=to_regprocedure('arnite_private.general_moderation_promotion_guard()'))
 or not arnite_private.general_moderation_creator_ok(actor) then raise insufficient_privilege; end if;
 if not exists(select 1 from auth.sessions s where s.id=session_ref and s.user_id=actor and s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp())) then raise insufficient_privilege; end if;
 if require_totp then
   if proof is null or proof<epoch-300 or proof>epoch+10 then raise sqlstate 'PT428'; end if;
   perform 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=actor and f.factor_type='totp' and f.status='verified'
   where s.id=session_ref and s.user_id=actor and s.aal='aal2' and s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp()) for share of s,f;
   if not found then raise sqlstate 'PT428'; end if;
 end if;
end;
$$;
revoke all on function arnite_private.general_moderation_owner_session(uuid,uuid,bigint,boolean) from public,anon,authenticated,service_role;
create function arnite_private.general_moderation_target_ok(actor uuid,target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select target is not null and actor is distinct from target and exists(select 1 from public.arnite_profiles p join auth.users u on u.id=p.id
 where p.id=target and p.role in ('viewer','commenter') and p.email=u.email and u.email_confirmed_at is not null and u.deleted_at is null)
 and not exists(select 1 from arnite_private.general_moderation_config c where c.creator_id=target)
$$;
revoke all on function arnite_private.general_moderation_target_ok(uuid,uuid) from public,anon,authenticated,service_role;

create function public.arnite_general_moderation_status(actor uuid,session_ref uuid,targets uuid[]) returns jsonb language plpgsql security definer set search_path='' as $$
declare allowed uuid[]; restrictions jsonb;
begin
 if targets is null or cardinality(targets)>50 or array_position(targets,null) is not null then raise invalid_parameter_value; end if;
 perform arnite_private.general_moderation_owner_session(actor,session_ref,null,false);
 select coalesce(array_agg(x),'{}'::uuid[]) into allowed from unnest(targets) x where arnite_private.general_moderation_target_ok(actor,x);
 select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'status',q.status,'expires_at',q.expires_at)) filter(where q.status is not null),'[]'::jsonb) into restrictions from (
 select u.id,case when s.status in ('pending_restrict','pending_clear') then 'unconfirmed'
 when s.status='banned' and u.banned_until>statement_timestamp()+interval '99 years' then 'banned'
 when s.status='suspended' and s.expires_at>statement_timestamp() and u.banned_until>statement_timestamp() and abs(extract(epoch from u.banned_until-s.expires_at))<2 then 'suspended'
 when s.status='banned' or (s.status='suspended' and s.expires_at>statement_timestamp()) or u.banned_until>statement_timestamp() then 'unconfirmed'
 else null end status,case when s.status='suspended' and s.expires_at>statement_timestamp() and u.banned_until>statement_timestamp() and abs(extract(epoch from u.banned_until-s.expires_at))<2 then s.expires_at else null end expires_at
 from auth.users u left join arnite_private.general_moderation_targets s on s.account_id=u.id where u.id=any(allowed)
 )q;
 return jsonb_build_object('enabled',true,'allowed_ids',allowed,'restrictions',restrictions,'scope','native-provider-and-existing-session-revocation');
end;
$$;
revoke all on function public.arnite_general_moderation_status(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.arnite_general_moderation_status(uuid,uuid,uuid[]) to service_role;

-- Prepare owner intent only. Provider failure must not revoke sessions or report success.
create function public.arnite_general_moderation_begin(actor uuid,session_ref uuid,proof bigint,target uuid,action text,hours integer,request_id uuid) returns text language plpgsql security definer set search_path='' as $$
declare prior arnite_private.general_moderation_targets%rowtype; pending text; native_until timestamptz;
begin
 if request_id is null or action is null or action not in ('banned','suspended','cleared') or (action='suspended' and (hours is null or hours not between 1 and 720)) or (action<>'suspended' and hours is not null) then raise invalid_parameter_value; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:general-native-moderation'));
 perform arnite_private.general_moderation_owner_session(actor,session_ref,proof,true);
 perform 1 from public.arnite_profiles p where p.id=target for update;
 if not arnite_private.general_moderation_target_ok(actor,target) then raise insufficient_privilege; end if;
 if (select count(*) from arnite_private.general_moderation_audit a where a.actor_id=actor and a.requested_at>statement_timestamp()-interval '1 minute')>=12 then raise sqlstate 'PT429'; end if;
 if exists(select 1 from arnite_private.general_moderation_audit a where a.request_id=arnite_general_moderation_begin.request_id) then raise sqlstate 'PT409'; end if;
 select * into prior from arnite_private.general_moderation_targets s where s.account_id=target for update;
 select banned_until into native_until from auth.users where id=target;
 if prior.status in ('pending_restrict','pending_clear') then raise sqlstate 'PT409'; end if;
 if action='cleared' and (prior.status is null or prior.status='cleared') then raise sqlstate 'PT409'; end if;
 if action<>'cleared' and prior.status='banned' then raise sqlstate 'PT409'; end if;
 -- An externally set native restriction is not silently overwritten or cleared by this service.
 if native_until>statement_timestamp() and not coalesce((prior.status='banned' and native_until>statement_timestamp()+interval '99 years') or (prior.status='suspended' and abs(extract(epoch from native_until-prior.expires_at))<2),false) then raise sqlstate 'PT409'; end if;
 if prior.status='banned' and (native_until is null or native_until<=statement_timestamp()) then raise sqlstate 'PT409'; end if;
 pending:=case when action='cleared' then 'pending_clear' else 'pending_restrict' end;
 insert into arnite_private.general_moderation_targets values(target,pending,request_id,null) on conflict(account_id) do update set status=excluded.status,request_id=excluded.request_id,expires_at=null;
 insert into arnite_private.general_moderation_audit(request_id,actor_id,target_id,operation,hours,previous_status,phase) values(request_id,actor,target,action,hours,prior.status,'prepared');
 return pending;
end;
$$;
revoke all on function public.arnite_general_moderation_begin(uuid,uuid,bigint,uuid,text,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.arnite_general_moderation_begin(uuid,uuid,bigint,uuid,text,integer,uuid) to service_role;

-- Confirm provider state inside transaction, then revoke only exact target's existing sessions.
-- Concurrent sign-in or preissued JWT direct APIs may survive. No existing authorization promises are changed.
create function public.arnite_general_moderation_finish(actor uuid,session_ref uuid,proof bigint,target uuid,request_id uuid,provider_banned_until timestamptz) returns text language plpgsql security definer set search_path='' as $$
declare prior_event arnite_private.general_moderation_audit%rowtype; native_until timestamptz;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:general-native-moderation'));
 perform arnite_private.general_moderation_owner_session(actor,session_ref,proof,true);
 perform 1 from public.arnite_profiles p where p.id=target for update;
 if not arnite_private.general_moderation_target_ok(actor,target) then raise insufficient_privilege; end if;
 select * into prior_event from arnite_private.general_moderation_audit a where a.request_id=arnite_general_moderation_finish.request_id and a.actor_id=actor and a.target_id=target and a.phase='prepared' for update;
 if not found or not exists(select 1 from arnite_private.general_moderation_targets s where s.account_id=target and s.request_id=prior_event.request_id and s.status in ('pending_restrict','pending_clear')) then raise sqlstate 'PT409'; end if;
 select banned_until into native_until from auth.users where id=target;
 if prior_event.operation='cleared' then
  if (native_until is not null and native_until>statement_timestamp()) or (provider_banned_until is not null and provider_banned_until>statement_timestamp()) then raise insufficient_privilege; end if;
 else
  if native_until is null or native_until<=statement_timestamp() or provider_banned_until is null or abs(extract(epoch from native_until-provider_banned_until))>=2 then raise insufficient_privilege; end if;
  if prior_event.operation='suspended' and abs(extract(epoch from native_until-prior_event.requested_at)-prior_event.hours*3600)>120 then raise insufficient_privilege; end if;
  if prior_event.operation='banned' and native_until<statement_timestamp()+interval '99 years' then raise insufficient_privilege; end if;
 end if;
 delete from auth.sessions s where s.user_id=target;
 update arnite_private.general_moderation_targets s set status=prior_event.operation,expires_at=case when prior_event.operation='suspended' then native_until else null end where s.account_id=target and s.request_id=prior_event.request_id;
 update arnite_private.general_moderation_audit a set phase='confirmed',confirmed_at=statement_timestamp() where a.request_id=prior_event.request_id and a.phase='prepared';
 if not found then raise insufficient_privilege; end if;
 return prior_event.operation;
end;
$$;
revoke all on function public.arnite_general_moderation_finish(uuid,uuid,bigint,uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.arnite_general_moderation_finish(uuid,uuid,bigint,uuid,uuid,timestamptz) to service_role;
commit;
