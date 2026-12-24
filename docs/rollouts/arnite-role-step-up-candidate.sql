-- Candidate after #80's original creator and verified provider session gate.
-- Do not apply until operator verifies current creator, hosted(never real-user)
-- TOTP/account recovery rehearsal, and all role assignment regression tests.
-- Existing public role and legacy admin wrappers share this private setter,
-- so no old REST/RPC fallback remains. Admin/Co-owner cannot assign roles.
create or replace function arnite_private.set_role(target uuid, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare actor uuid; previous_role text;
begin
  if new_role is null or new_role not in ('admin','writer','moderator','commenter','viewer') then
    raise exception 'Invalid role' using errcode='22023';
  end if;
  -- #80's private gate binds creator, locks both profile rows, requires policy,
  -- verifies signed live same-session JWT AAL2 and verified TOTP <=300 seconds,
  -- rejects creator as target, and is disabled until operator activation.
  select c.caller,c.target_role into actor,previous_role
  from arnite_private.account_control_roles(target,'role',new_role) c;
  if previous_role is distinct from new_role then
    update public.arnite_profiles set role=new_role where id=target;
    insert into arnite_private.account_control_events(actor_id,target_id,action,old_role,new_role)
      values(actor,target,'role_changed',previous_role,new_role);
  end if;
end;
$$;
revoke all on function arnite_private.set_role(uuid,text) from public, anon, authenticated, service_role;
