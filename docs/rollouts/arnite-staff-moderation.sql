-- Private proposal only: independent gate, no production activation.
begin;
create table arnite_private.staff_moderation_config(singleton boolean primary key check(singleton),enabled boolean not null default false);
insert into arnite_private.staff_moderation_config values(true,false);
create table arnite_private.staff_moderation_dispatch(request_id uuid primary key,actor_id uuid not null,session_ref uuid not null,proof bigint not null,target_id uuid not null);
alter table arnite_private.staff_moderation_config enable row level security;
alter table arnite_private.staff_moderation_dispatch enable row level security;
revoke all on arnite_private.staff_moderation_config,arnite_private.staff_moderation_dispatch from public,anon,authenticated,service_role;
create function arnite_private.staff_moderation_session(actor uuid,session_ref uuid,proof bigint default null,require_totp boolean default true) returns void language plpgsql security definer set search_path='' as $$
declare epoch bigint:=floor(extract(epoch from statement_timestamp()))::bigint; actor_role text;
begin
 if not exists(select 1 from arnite_private.general_moderation_config c where singleton and enabled )
 or not exists(select 1 from pg_trigger where tgrelid='public.arnite_profiles'::regclass and tgname='arnite_general_moderation_promotion_guard' and tgenabled in ('O','A') and tgfoid=to_regprocedure('arnite_private.general_moderation_promotion_guard()'))
 or not exists(select 1 from arnite_private.staff_moderation_config where singleton and enabled) then raise insufficient_privilege; end if;
 perform 1 from public.arnite_profiles p join auth.users u on u.id=p.id join public.arnite_account_acknowledgments a on a.user_id=p.id join arnite_private.account_policy_config c on c.singleton and c.current_version=a.policy_version
 where p.id=actor and p.role in ('owner','co_owner','admin','managing_director') and u.email_confirmed_at is not null and u.deleted_at is null and (u.banned_until is null or u.banned_until<=statement_timestamp())
 and (p.role<>'co_owner' or exists(select 1 from arnite_private.coowner_config z join arnite_private.general_moderation_config g on g.creator_id=z.creator where z.singleton and z.enabled))
 and (p.role<>'managing_director' or exists(select 1 from arnite_private.managing_director_config z join arnite_private.general_moderation_config g on g.creator_id=z.creator where z.singleton and z.enabled))
 and (p.role<>'owner' or arnite_private.general_moderation_creator_ok(actor) and exists(select 1 from arnite_private.general_moderation_config where creator_id=actor)) for share of p,u,a,c;
 if not found then raise insufficient_privilege; end if;
 perform 1 from arnite_private.staff_moderation_config where singleton and enabled for share;
 if not found then raise insufficient_privilege; end if;
 perform 1 from arnite_private.general_moderation_config where singleton and enabled for share;
 if not found then raise insufficient_privilege; end if;
 select role into actor_role from public.arnite_profiles where id=actor;
 if actor_role='co_owner' then
   perform 1 from arnite_private.coowner_config z join arnite_private.general_moderation_config g on g.creator_id=z.creator where z.singleton and z.enabled for share of z;
   if not found then raise insufficient_privilege; end if;
 elsif actor_role='managing_director' then
   perform 1 from arnite_private.managing_director_config z join arnite_private.general_moderation_config g on g.creator_id=z.creator where z.singleton and z.enabled for share of z;
   if not found then raise insufficient_privilege; end if;
 end if;
 if not exists(select 1 from auth.sessions s where s.id=session_ref and s.user_id=actor and s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp())) then raise insufficient_privilege; end if;
 if require_totp then
   if proof is null or proof<epoch-300 or proof>epoch+10 then raise sqlstate 'PT428'; end if;
   perform 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=actor and f.factor_type='totp' and f.status='verified'
   where s.id=session_ref and s.user_id=actor and s.aal='aal2' and s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp()) for share of s,f;
   if not found then raise sqlstate 'PT428'; end if;
 end if;
end;
$$;
revoke all on function arnite_private.staff_moderation_session(uuid,uuid,bigint,boolean) from public,anon,authenticated,service_role;

create function public.arnite_staff_moderation_status(actor uuid,session_ref uuid,targets uuid[]) returns jsonb language plpgsql security definer set search_path='' as $$
declare allowed uuid[]; restrictions jsonb;
begin
 if targets is null or cardinality(targets)>50 or array_position(targets,null) is not null then raise invalid_parameter_value; end if;
 perform arnite_private.staff_moderation_session(actor,session_ref,null,false);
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
revoke all on function public.arnite_staff_moderation_status(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.arnite_staff_moderation_status(uuid,uuid,uuid[]) to service_role;

-- Prepare owner intent only. Provider failure must not revoke sessions or report success.
create function public.arnite_staff_moderation_begin(actor uuid,session_ref uuid,proof bigint,target uuid,action text,hours integer,request_id uuid) returns text language plpgsql security definer set search_path='' as $$
declare prior arnite_private.general_moderation_targets%rowtype; pending text; native_until timestamptz;
begin
 if request_id is null or action is null or action not in ('banned','suspended','cleared') or (action='suspended' and (hours is null or hours not between 1 and 720)) or (action<>'suspended' and hours is not null) then raise invalid_parameter_value; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:general-native-moderation'));
 perform arnite_private.staff_moderation_session(actor,session_ref,proof,true);
 perform 1 from public.arnite_profiles p where p.id=target for update;
 if not arnite_private.general_moderation_target_ok(actor,target) then raise insufficient_privilege; end if;
 if (select count(*) from arnite_private.general_moderation_audit a where a.actor_id=actor and a.requested_at>statement_timestamp()-interval '1 minute')>=12 then raise sqlstate 'PT429'; end if;
 if exists(select 1 from arnite_private.general_moderation_audit a where a.request_id=arnite_staff_moderation_begin.request_id) then raise sqlstate 'PT409'; end if;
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
 insert into arnite_private.staff_moderation_dispatch(request_id,actor_id,session_ref,proof,target_id) values(request_id,actor,session_ref,proof,target);
 return pending;
end;
$$;
revoke all on function public.arnite_staff_moderation_begin(uuid,uuid,bigint,uuid,text,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.arnite_staff_moderation_begin(uuid,uuid,bigint,uuid,text,integer,uuid) to service_role;

-- Confirm provider state inside transaction, then revoke only exact target's existing sessions.
-- Concurrent sign-in or preissued JWT direct APIs may survive. No existing authorization promises are changed.
create function public.arnite_staff_moderation_finish(actor uuid,session_ref uuid,proof bigint,target uuid,request_id uuid,provider_banned_until timestamptz) returns text language plpgsql security definer set search_path='' as $$
declare prior_event arnite_private.general_moderation_audit%rowtype; native_until timestamptz;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:general-native-moderation'));
 -- Begin is the irrevocable dispatch authorization under locked actor profile/session; finish confirms only the exact committed request.
 perform 1 from arnite_private.staff_moderation_dispatch d where d.request_id=arnite_staff_moderation_finish.request_id and d.actor_id=actor and d.session_ref=arnite_staff_moderation_finish.session_ref and d.proof=arnite_staff_moderation_finish.proof and d.target_id=target for share;
 if not found then raise insufficient_privilege; end if;
 perform 1 from public.arnite_profiles p where p.id=target for update;
 if not arnite_private.general_moderation_target_ok(actor,target) then raise insufficient_privilege; end if;
 select * into prior_event from arnite_private.general_moderation_audit a where a.request_id=arnite_staff_moderation_finish.request_id and a.actor_id=actor and a.target_id=target and a.phase='prepared' for update;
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
revoke all on function public.arnite_staff_moderation_finish(uuid,uuid,bigint,uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.arnite_staff_moderation_finish(uuid,uuid,bigint,uuid,uuid,timestamptz) to service_role;

-- An already-dispatched uncertain action can be confirmed by the fresh original owner,
-- after the trusted operator independently reads the native provider. No native action is reissued.
create function public.arnite_staff_moderation_reconcile(owner_actor uuid,owner_session uuid,owner_proof bigint,target uuid,request_id uuid,provider_banned_until timestamptz) returns text language plpgsql security definer set search_path='' as $$
declare d arnite_private.staff_moderation_dispatch%rowtype;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:general-native-moderation'));
 perform arnite_private.general_moderation_owner_session(owner_actor,owner_session,owner_proof,true);
 select * into d from arnite_private.staff_moderation_dispatch s where s.request_id=arnite_staff_moderation_reconcile.request_id and s.target_id=target for share;
 if not found then raise insufficient_privilege; end if;
 return public.arnite_staff_moderation_finish(d.actor_id,d.session_ref,d.proof,d.target_id,d.request_id,provider_banned_until);
end;
$$;
revoke all on function public.arnite_staff_moderation_reconcile(uuid,uuid,bigint,uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.arnite_staff_moderation_reconcile(uuid,uuid,bigint,uuid,uuid,timestamptz) to service_role;
-- Limited ordinary-member directory for MD, not the wider Admin directory or RLS.
create function public.arnite_staff_moderation_directory(actor uuid,session_ref uuid,page_index integer) returns jsonb language plpgsql security definer set search_path='' as $$
declare rows jsonb;
begin
 if page_index is null or page_index<0 or page_index>9999 then raise invalid_parameter_value; end if;
 perform arnite_private.staff_moderation_session(actor,session_ref,null,false);
 if not exists(select 1 from public.arnite_profiles where id=actor and role='managing_director') then raise insufficient_privilege; end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'email',q.email,'display_name',q.display_name,'role',q.role,'created_at',q.created_at) order by q.created_at desc,q.id),'[]'::jsonb) into rows
 from (select p.id,p.email,p.display_name,p.role,p.created_at from public.arnite_profiles p
 where arnite_private.general_moderation_target_ok(actor,p.id) order by p.created_at desc,p.id limit 26 offset page_index*25) q;
 return jsonb_build_object('enabled',true,'scope','native-provider-and-existing-session-revocation','rows',rows);
end;
$$;
revoke all on function public.arnite_staff_moderation_directory(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.arnite_staff_moderation_directory(uuid,uuid,integer) to service_role;
commit;