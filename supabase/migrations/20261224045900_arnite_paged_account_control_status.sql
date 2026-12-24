-- Status for the actual displayed directory page; do not infer active state from a truncated global list.
create function arnite_private.account_control_status_for(p_targets uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); creator uuid;
begin
  if actor is null or arnite_private.my_role() is distinct from 'owner' or not arnite_private.account_policy_allows_access() then raise insufficient_privilege; end if;
  if p_targets is null or cardinality(p_targets)>50 or array_position(p_targets,null) is not null then raise invalid_parameter_value; end if;
  select c.creator_id into creator from arnite_private.account_control_config c where c.singleton and c.enabled;
  if creator is null then return jsonb_build_object('enabled',false); end if;
  if actor is distinct from creator then raise insufficient_privilege; end if;
  return jsonb_build_object('enabled',true,'creator',true,'restrictions',coalesce((select jsonb_agg(to_jsonb(x)) from (
    select r.account_id as id,r.status,r.expires_at
    from arnite_private.account_restrictions r join public.arnite_profiles p on p.id=r.account_id
    where r.account_id=any(p_targets) and r.account_id<>creator and arnite_private.account_is_restricted(r.account_id)
  )x),'[]'::jsonb));
end;
$$;
revoke all on function arnite_private.account_control_status_for(uuid[]) from public,anon,authenticated,service_role;
grant execute on function arnite_private.account_control_status_for(uuid[]) to authenticated;
create function public.arnite_account_control_status_for(p_targets uuid[])
returns jsonb language sql stable security invoker set search_path='' as $$
 select arnite_private.account_control_status_for(p_targets);
$$;
revoke all on function public.arnite_account_control_status_for(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.arnite_account_control_status_for(uuid[]) to authenticated;