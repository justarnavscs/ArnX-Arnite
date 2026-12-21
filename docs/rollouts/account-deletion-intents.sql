-- Load in a synthetic environment after account-deletion-transaction.sql.
-- No automatic migration, sending, live provider changes, or activation.
begin;
create table arnite_private.account_deletion_intents (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null references auth.sessions(id) on delete cascade,
  started_at timestamptz not null default pg_catalog.clock_timestamp(),
  provider_challenge_id text,
  proof_lease uuid,
  attempts integer not null default 0 check (attempts between 0 and 5)
);
create index account_deletion_intents_window
  on arnite_private.account_deletion_intents (user_id, started_at desc);
alter table arnite_private.account_deletion_intents enable row level security;
revoke all on arnite_private.account_deletion_intents from public, anon, authenticated, supabase_auth_admin, service_role;

-- One serialization point per account. The trusted service adapter derives
-- actor/session from validated claims; none of these is a browser argument.
create function public.arnite_deletion_intent(
  operation text, actor_id uuid, actor_session_id uuid, intent_id uuid default null,
  provider_reference text default null, attempt_lease uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  picked arnite_private.account_deletion_intents%rowtype;
  deadline timestamptz;
  minute_starts bigint;
  hour_starts bigint;
  proof uuid;
begin
  perform arnite_private.lock_deletable_account(actor_id,actor_session_id);
  deadline := pg_catalog.clock_timestamp();
  if operation='start' then
    if intent_id is not null or provider_reference is not null or attempt_lease is not null then
      raise exception 'Request unavailable' using errcode='42501';
    end if;
    select count(*) filter(where i.started_at>deadline-interval '1 minute'),count(*)
      into minute_starts,hour_starts
      from arnite_private.account_deletion_intents i
      where i.user_id=actor_id and i.started_at>deadline-interval '1 hour';
    if minute_starts>=1 or hour_starts>=3 then raise exception 'Try again later' using errcode='PT429'; end if;
    -- Any older steps for this account stop being active, but keep their
    -- original timestamps for rate enforcement.
    update arnite_private.account_deletion_intents i set attempts=5,proof_lease=null
      where i.user_id=actor_id and i.started_at>deadline-interval '5 minutes' and i.attempts<5;
    delete from arnite_private.account_deletion_proofs p where p.user_id=actor_id;
    delete from arnite_private.account_deletion_intents i
      where i.user_id=actor_id and i.started_at<=deadline-interval '1 hour';
    insert into arnite_private.account_deletion_intents (user_id,session_id,started_at)
      values (actor_id,actor_session_id,deadline) returning * into picked;
    return pg_catalog.jsonb_build_object('intentId',picked.id, 'expiresAt',deadline+interval '5 minutes');
  end if;
  select * into picked from arnite_private.account_deletion_intents i
    where i.id=intent_id and i.user_id=actor_id and i.session_id=actor_session_id
      and i.started_at>deadline-interval '5 minutes' for update;
  if not found then raise exception 'Request unavailable' using errcode='42501'; end if;
  if operation='bind' and picked.attempts=0 and picked.provider_challenge_id is null
      and provider_reference ~ '^[A-Za-z0-9_-]{1,180}$' and attempt_lease is null then
    update arnite_private.account_deletion_intents i set provider_challenge_id=provider_reference where i.id=picked.id;
    return '{}'::jsonb;
  elsif operation='claim' and picked.provider_challenge_id is not null and picked.proof_lease is null
      and provider_reference is null and attempt_lease is null then
    if picked.attempts>=5 then raise exception 'Try again later' using errcode='PT429'; end if;
    update arnite_private.account_deletion_intents i set attempts=i.attempts+1,proof_lease=pg_catalog.gen_random_uuid()
      where i.id=picked.id returning * into picked;
    return pg_catalog.jsonb_build_object('challengeId',picked.provider_challenge_id,'lease',picked.proof_lease);
  elsif operation in ('rejected','verified') and picked.proof_lease=attempt_lease and provider_reference is null then
    if operation='rejected' then
      update arnite_private.account_deletion_intents i set proof_lease=null where i.id=picked.id;
      return '{}'::jsonb;
    end if;
    proof := public.arnite_issue_verified_deletion_proof(actor_id,actor_session_id);
    update arnite_private.account_deletion_intents i set attempts=5,proof_lease=null where i.id=picked.id;
    return pg_catalog.jsonb_build_object('proofId',proof);
  end if;
  raise exception 'Request unavailable' using errcode='42501';
end;
$$;
revoke all on function public.arnite_deletion_intent(text,uuid,uuid,uuid,text,uuid)
  from public, anon, authenticated, supabase_auth_admin, service_role;
grant execute on function public.arnite_deletion_intent(text,uuid,uuid,uuid,text,uuid) to service_role;
-- The only RPC path to issue a proof now consumes a server-side lease.
revoke execute on function public.arnite_issue_verified_deletion_proof(uuid,uuid) from service_role;
commit;
