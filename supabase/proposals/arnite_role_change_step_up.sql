-- Proposal only. No #80 dependency; additive trigger, initially dormant.
-- Review against exact hosted profiles/session/factor schema and owner policy.
create table arnite_private.role_step_up_config (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false
);
insert into arnite_private.role_step_up_config(singleton,enabled) values(true,false);
alter table arnite_private.role_step_up_config enable row level security;
revoke all on arnite_private.role_step_up_config from public,anon,authenticated,service_role;

create function arnite_private.require_role_change_totp()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  enabled boolean;
  actor uuid;
  claims jsonb;
  sid text;
  proof bigint;
  now_seconds bigint;
begin
  if old.role is not distinct from new.role then return new; end if;
  select c.enabled into enabled from arnite_private.role_step_up_config c where c.singleton;
  if not found then raise insufficient_privilege using message='Role change configuration unavailable'; end if;
  if not enabled then return new; end if;
  actor:=auth.uid(); claims:=auth.jwt(); now_seconds:=floor(extract(epoch from statement_timestamp()))::bigint;

  -- Independent restrictive gate: never grants authority. Preserve current
  -- policy, prohibit creator/self/owner assignment and co-owner promotion.
  if actor is null or actor=old.id or old.role='owner' or new.role='owner' or
      claims->>'sub' is distinct from actor::text or claims->>'role' is distinct from 'authenticated' or
      not coalesce(arnite_private.account_policy_allows_access(),false) then
    raise insufficient_privilege using message='Only the current owner can change another account role';
  end if;
  perform 1 from public.arnite_profiles p where p.id=actor and p.role='owner' for share;
  if not found then raise insufficient_privilege using message='Only the current owner can change another account role'; end if;
  sid:=claims->>'session_id';
  select max(case when jsonb_typeof(e.value->'timestamp')='number'
      and e.value->>'timestamp' ~ '^[0-9]{1,10}$' then (e.value->>'timestamp')::bigint end)
    into proof from jsonb_array_elements(case when jsonb_typeof(claims->'amr')='array'
      then claims->'amr' else '[]'::jsonb end) e where e.value->>'method'='totp';
  if claims->>'aal' is distinct from 'aal2' or proof is null or proof<now_seconds-300 or proof>now_seconds+10 or
      sid is null or sid !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then
    raise sqlstate 'PT428' using message='Verify a fresh authenticator code before changing a role';
  end if;
  perform 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
    where s.id=sid::uuid and s.user_id=actor and s.aal::text='aal2'
      and (s.not_after is null or s.not_after>statement_timestamp())
      and f.status::text='verified' and f.factor_type::text='totp' for share of s,f;
  if not found then raise sqlstate 'PT428' using message='Verify a fresh authenticator code before changing a role'; end if;
  return new;
end $$;
revoke all on function arnite_private.require_role_change_totp() from public,anon,authenticated,service_role;
create trigger arnite_role_change_step_up before update of role on public.arnite_profiles
for each row execute function arnite_private.require_role_change_totp();
