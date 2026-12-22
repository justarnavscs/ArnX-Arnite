-- See docs/rollouts/arnite-browser-push-step-up.md before activation.
-- No factor enrollment, user-role change, or global login setting is altered.
-- Existing deployments keep serving while legacy_allowed is true. Once the new
-- guarded deployment is confirmed, close the old database entry point as well.
begin;
create table arnite_private.push_step_up_rollout (
  singleton boolean primary key default true check (singleton),
  legacy_allowed boolean not null
);
insert into arnite_private.push_step_up_rollout (legacy_allowed) values (true);
alter table arnite_private.push_step_up_rollout enable row level security;
revoke all on arnite_private.push_step_up_rollout from public, anon, authenticated, service_role;

alter function public.arnite_claim_push_broadcast(uuid,uuid) set schema arnite_private;
alter function arnite_private.arnite_claim_push_broadcast(uuid,uuid) rename to claim_push_broadcast;
revoke all on function arnite_private.claim_push_broadcast(uuid,uuid) from public, anon, authenticated, service_role;

-- Keep previous releases compatible until the rollout is deliberately activated.
create function public.arnite_claim_push_broadcast(actor uuid, request_id uuid)
returns table(endpoint text, p256dh text, auth_secret text)
language plpgsql security definer set search_path = '' as $$
begin
  if (select legacy_allowed from arnite_private.push_step_up_rollout where singleton for share) is distinct from true then
    raise sqlstate 'PT428' using message = 'Authenticator verification is required';
  end if;
  return query select c.endpoint,c.p256dh,c.auth_secret from arnite_private.claim_push_broadcast(actor,request_id) c;
end;
$$;

-- Only Arnite's existing server role may submit claims verified by Auth.
-- This is not callable by browser tokens; it checks the live session and the
-- verified factor attached to that exact session before the original owner,
-- account-policy, audience, idempotency and cooldown checks.
create function public.arnite_claim_verified_push_broadcast(
  actor uuid, request_id uuid, session_ref uuid, verified_at_seconds bigint
)
returns table(endpoint text, p256dh text, auth_secret text)
language plpgsql security definer set search_path = '' as $$
declare
  now_seconds bigint := floor(extract(epoch from statement_timestamp()))::bigint;
begin
  if verified_at_seconds is null or verified_at_seconds < now_seconds - 300
     or verified_at_seconds > now_seconds + 10 then
    raise sqlstate 'PT428' using message = 'Authenticator verification is required';
  end if;
  perform 1 from auth.sessions s
    join auth.mfa_factors f on f.id = s.factor_id and f.user_id = s.user_id
    where s.id = session_ref and s.user_id = actor and s.aal = 'aal2'
      and (s.not_after is null or s.not_after > statement_timestamp())
      and f.status = 'verified' and f.factor_type = 'totp'
    for share of s,f;
  if not found then
    raise sqlstate 'PT428' using message = 'Authenticator verification is required';
  end if;
  return query select c.endpoint,c.p256dh,c.auth_secret from arnite_private.claim_push_broadcast(actor,request_id) c;
end;
$$;

revoke all on function public.arnite_claim_push_broadcast(uuid,uuid),
  public.arnite_claim_verified_push_broadcast(uuid,uuid,uuid,bigint)
from public, anon, authenticated, service_role;
grant execute on function public.arnite_claim_push_broadcast(uuid,uuid),
  public.arnite_claim_verified_push_broadcast(uuid,uuid,uuid,bigint)
to service_role;
commit;
