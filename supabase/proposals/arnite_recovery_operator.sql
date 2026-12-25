-- Private proposal only: never install as a production migration.
-- Additive, opt-in, no external-facing RPC, no delegated roles or secrets.
create table arnite_private.recovery_operator_config(
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false
);
insert into arnite_private.recovery_operator_config(singleton) values(true);
alter table arnite_private.recovery_operator_config enable row level security;
revoke all on arnite_private.recovery_operator_config from public,anon,authenticated,service_role;

-- Caller must be a separately reviewed server-owned operation, never a client API.
-- Hold config + role rows throughout the protected transaction; provider proof
-- locks the current session/factor/user. Revalidate at every destructive stage,
-- not at job submission only. No permission to recover/reset the pinned owner,
-- change roles, access provider secrets or overwrite production is implied.
create function arnite_private.require_recovery_operator() returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); pinned uuid; delegate_on boolean; recovery_on boolean; actor_role text;
begin
 select c.enabled into recovery_on from arnite_private.recovery_operator_config c
 where c.singleton for share;
 if actor is null or not coalesce(recovery_on,false) then raise insufficient_privilege; end if;
 select c.creator,c.enabled into pinned,delegate_on from arnite_private.coowner_config c
 where c.singleton for share;
 select p.role into actor_role from public.arnite_profiles p where p.id=actor for share;
 if pinned is null or actor_role is null or not (
  (actor=pinned and actor_role='owner') or
  (actor<>pinned and actor_role='co_owner' and coalesce(delegate_on,false))
 ) or arnite_private.account_policy_allows_access() is distinct from true then
  raise insufficient_privilege;
 end if;
 perform arnite_private.coowner_require_fresh(actor);
 return actor;
end $$;
revoke all on function arnite_private.require_recovery_operator() from public,anon,authenticated,service_role;
