-- Read-only staff promotion readiness, install separately after review.
-- Does not alter either existing setter, role guard, audit, grants or config.
begin;
create function arnite_private.staff_promotion_status(target uuid, kind text)
returns text language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); claims jsonb:=auth.jwt(); sid text:=claims->>'session_id'; enabled boolean;
begin
 if actor is null or target is null or actor=target or
   coalesce(kind,'') not in ('co_owner','managing_director') or
   claims->>'sub' is distinct from actor::text or claims->>'role' is distinct from 'authenticated' or
   claims->>'is_anonymous' is distinct from 'false' or claims->>'client_id' is not null or
   coalesce(claims->>'aal','') not in ('aal1','aal2') or
   sid is null or sid !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' or
   arnite_private.account_policy_allows_access() is not true
 then raise insufficient_privilege; end if;
 if not exists(select 1 from arnite_private.coowner_config c
      join public.arnite_profiles p on p.id=c.creator and p.role='owner'
      join auth.users u on u.id=p.id and u.email=p.email
      join auth.sessions s on s.user_id=u.id
      where c.singleton and c.creator=actor and s.id=sid::uuid and
      s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp()) and
      u.deleted_at is null and u.is_anonymous is false and u.email_confirmed_at is not null and
      (u.banned_until is null or u.banned_until<=statement_timestamp()))
 then raise insufficient_privilege; end if;
 -- The Owner can inspect readiness without proving a new MFA challenge.
 -- This is advisory only; existing setters/transition triggers still lock
 -- and revalidate fresh MFA, target role, eligibility and all privileges.
 if kind='co_owner' then
   select c.enabled into enabled from arnite_private.coowner_config c where c.singleton and c.creator=actor;
 else
   select c.enabled into enabled from arnite_private.managing_director_config c where c.singleton and c.creator=actor;
 end if;
 if not coalesce(enabled,false) then return 'unavailable'; end if;
 if not exists(select 1 from public.arnite_profiles p join auth.users u on u.id=p.id
   where p.id=target and p.role='admin' and u.email=p.email and u.deleted_at is null
   and u.is_anonymous is false and u.email_confirmed_at is not null and
   (u.banned_until is null or u.banned_until<=statement_timestamp()))
 then return 'not_eligible'; end if;
 if 2 > (select count(distinct f.id) from auth.mfa_factors f where f.user_id=target and
    f.status::text='verified' and f.factor_type::text='totp')
 then return 'needs_authenticators'; end if;
 return 'eligible';
end $$;
revoke all on function arnite_private.staff_promotion_status(uuid,text) from public,anon,authenticated,service_role;
grant execute on function arnite_private.staff_promotion_status(uuid,text) to authenticated;
create function public.arnite_staff_promotion_status(target uuid,kind text) returns text
language sql stable security invoker set search_path='' as $$
 select arnite_private.staff_promotion_status(target,kind)
$$;
revoke all on function public.arnite_staff_promotion_status(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.arnite_staff_promotion_status(uuid,text) to authenticated;
commit;
