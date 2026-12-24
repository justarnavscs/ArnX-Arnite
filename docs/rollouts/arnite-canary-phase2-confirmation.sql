-- Confirmed-only canary candidate. No existing helper, auth policy, or permission function is changed.
-- New read-only service RPCs. Separately reviewed; keep rollout disabled until confirmed-only semantics approved.
begin;
create function public.arnite_canary_phase2_verify_confirmation(actor uuid,session_ref uuid,proof bigint,target uuid,request_id uuid,operation text)
returns boolean language plpgsql volatile security definer set search_path='' as $$
begin
 perform arnite_private.canary_phase2_authorize(actor,session_ref,proof,target);
 return exists(
   select 1 from arnite_private.canary_phase2_state s join arnite_private.canary_phase2_events e
     on e.request_id=s.request_id and e.target_id=s.account_id
   join auth.users u on u.id=s.account_id
   where s.account_id=target and s.request_id=arnite_canary_phase2_verify_confirmation.request_id and s.operation=arnite_canary_phase2_verify_confirmation.operation
     and s.status=s.operation and e.actor_id=actor and e.phase='confirmed'
     and not exists(select 1 from auth.sessions a where a.user_id=target)
     and case s.status when 'cleared' then (u.banned_until is null or u.banned_until<=statement_timestamp())
       when 'suspended' then s.expires_at>statement_timestamp() and u.banned_until>statement_timestamp() and abs(extract(epoch from u.banned_until-s.expires_at))<2
       when 'banned' then u.banned_until>statement_timestamp()
       else false end
 );
end;
$$;
revoke all on function public.arnite_canary_phase2_verify_confirmation(uuid,uuid,bigint,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.arnite_canary_phase2_verify_confirmation(uuid,uuid,bigint,uuid,uuid,text) to service_role;

create function public.arnite_canary_phase2_confirmed_status(actor uuid,session_ref uuid,targets uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare base jsonb; allowed uuid[]; statuses jsonb;
begin
 base:=public.arnite_canary_phase2_status(actor,session_ref,targets);
 if base->>'enabled' is distinct from 'true' then return jsonb_build_object('enabled',false); end if;
 select coalesce(array_agg(x::uuid),'{}'::uuid[]) into allowed from jsonb_array_elements_text(base->'allowed_ids') x;
 select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'status',q.status,'expires_at',q.expires_at)) filter(where q.status is not null),'[]'::jsonb)
 into statuses from (
   select u.id,case
     when s.status in ('pending_restrict','pending_clear') then 'unconfirmed'
     when s.status='banned' and u.banned_until>statement_timestamp() and not exists(select 1 from auth.sessions a where a.user_id=u.id) then 'banned'
     when s.status='suspended' and s.expires_at>statement_timestamp() and u.banned_until>statement_timestamp()
       and abs(extract(epoch from u.banned_until-s.expires_at))<2 and not exists(select 1 from auth.sessions a where a.user_id=u.id) then 'suspended'
     when s.status='banned' or (s.status='suspended' and s.expires_at>statement_timestamp()) or u.banned_until>statement_timestamp() then 'unconfirmed'
     else null end status,
     case when s.status='suspended' and s.expires_at>statement_timestamp() and u.banned_until>statement_timestamp()
       and abs(extract(epoch from u.banned_until-s.expires_at))<2 and not exists(select 1 from auth.sessions a where a.user_id=u.id) then s.expires_at else null end expires_at
   from auth.users u left join arnite_private.canary_phase2_state s on s.account_id=u.id where u.id=any(allowed)
 ) q;
 return jsonb_build_object('enabled',true,'canary',true,'allowed_ids',allowed,'restrictions',statuses);
end;
$$;
revoke all on function public.arnite_canary_phase2_confirmed_status(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.arnite_canary_phase2_confirmed_status(uuid,uuid,uuid[]) to service_role;
commit;