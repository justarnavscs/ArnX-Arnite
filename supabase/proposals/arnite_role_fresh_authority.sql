-- DORMANT PROPOSAL. Review and apply only in disposable provider fixtures; not a migration.
-- Requires the installed coowner_live_proof/require_fresh helper, pinned owner and transition guards.
create or replace function arnite_private.set_role(target uuid, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  target_role text;
begin
  if actor is null or actor = target or not arnite_private.account_policy_allows_access() then
    raise exception 'Only the site owner can change another account role' using errcode = '42501';
  end if;
  select role into actor_role from public.arnite_profiles where id = actor for share;
  if actor_role is null or actor_role not in ('owner','admin','co_owner') then
    raise exception 'You cannot assign this role' using errcode = '42501';
  end if;
  if new_role is null or new_role not in ('admin', 'writer', 'moderator', 'commenter', 'viewer') then
    raise exception 'Invalid role' using errcode = '22023';
  end if;
  select role into target_role from public.arnite_profiles where id = target for update;
  if target_role is null or target_role in ('owner','co_owner') or (actor_role = 'admin' and target_role = 'admin') then
    raise exception 'You cannot change this account' using errcode = '42501';
  end if;
  if actor_role = 'admin' and (target_role = 'writer' or new_role = 'writer') then
    raise exception 'Only the site owner can change the Writer role' using errcode = '42501';
  end if;
  if actor_role='co_owner' then
    if not arnite_private.coowner_access() then raise insufficient_privilege; end if;
  end if;
  -- UI role state is not authority: every authorized role writer must prove a current verified session.
  perform arnite_private.coowner_require_fresh(actor);
  if target_role is distinct from new_role then
    if actor_role='co_owner' then
      insert into arnite_private.coowner_role_audit(actor,target,old_role,new_role) values(actor,target,target_role,new_role);
    end if;
    update public.arnite_profiles set role = new_role where id = target;
  end if;
end;
$$;
