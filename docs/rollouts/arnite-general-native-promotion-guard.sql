-- Separate exact targeted promotion interlock, required before enabling general moderation.
-- No change to existing role RPC, role function, RLS or Auth helper. Non-target roles untouched.
begin;
create function arnite_private.general_moderation_promotion_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from arnite_private.general_moderation_targets m left join auth.users u on u.id=m.account_id where m.account_id=old.id and (
    m.status in ('pending_restrict','pending_clear','banned') or (m.status='suspended' and (m.expires_at>statement_timestamp() or u.banned_until>statement_timestamp()))
 )) then raise sqlstate 'PT409' using message='Reconcile or clear the account restriction before promoting this member'; end if;
 return new;
end;
$$;
revoke all on function arnite_private.general_moderation_promotion_guard() from public,anon,authenticated,service_role;
create trigger arnite_general_moderation_promotion_guard before update of role on public.arnite_profiles for each row
when (old.role in ('viewer','commenter') and new.role not in ('viewer','commenter') and old.role is distinct from new.role)
execute function arnite_private.general_moderation_promotion_guard();
commit;