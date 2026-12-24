-- Phase 2 integration, reviewed separately from existing Phase1/2.
-- New service-only read RPC, no Auth hook or permission replacement.
begin;
create function public.arnite_canary_phase2_status(actor uuid,session_ref uuid,targets uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare allowed uuid[]; states jsonb;
begin
 if targets is null or cardinality(targets)>50 or array_position(targets,null) is not null then raise invalid_parameter_value; end if;
 if actor is null or session_ref is null or not exists(
   select 1 from arnite_private.canary_phase1_config c join public.arnite_profiles p on p.id=c.creator_id
   join arnite_private.account_policy_config cfg on cfg.singleton
   join public.arnite_account_acknowledgments a on a.user_id=p.id and a.policy_version=cfg.current_version
   join auth.sessions s on s.user_id=p.id and s.id=session_ref
   join auth.users u on u.id=p.id
   where c.singleton and c.creator_id=actor and p.role='owner' and u.email_confirmed_at is not null
   and u.deleted_at is null and (u.banned_until is null or u.banned_until<=statement_timestamp())
   and (s.not_after is null or s.not_after>statement_timestamp())
 ) then raise insufficient_privilege; end if;
 if not exists(select 1 from arnite_private.canary_phase2_rollout where singleton and enabled)
    or (select count(*) from arnite_private.canary_phase1_targets)<>3 then
   return jsonb_build_object('enabled',false);
 end if;
 select coalesce(array_agg(t.account_id order by t.slot),'{}'::uuid[]) into allowed from arnite_private.canary_phase1_targets t
 join public.arnite_profiles p on p.id=t.account_id join auth.users u on u.id=p.id
 where t.account_id=any(targets) and p.role='commenter' and p.email='fake'||t.slot::text||'@arnite-canary.invalid' and u.email=p.email;
 select coalesce(jsonb_agg(jsonb_build_object('id',s.account_id,'status',s.status,'expires_at',s.expires_at)),'[]'::jsonb)
 into states from arnite_private.canary_phase2_state s where s.account_id=any(allowed) and
 (s.status in ('pending_restrict','banned','pending_clear') or (s.status='suspended' and s.expires_at>statement_timestamp()));
 return jsonb_build_object('enabled',true,'canary',true,'allowed_ids',allowed,'restrictions',states);
end;
$$;
revoke all on function public.arnite_canary_phase2_status(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.arnite_canary_phase2_status(uuid,uuid,uuid[]) to service_role;
commit;