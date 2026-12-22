-- Prototype only. Load privately after account-deletion-transaction.sql.
-- No browser/service execution, worker, Auth hook, or activation.
begin;
create table arnite_private.account_deletion_grace (
  user_id uuid primary key references auth.users(id) on delete cascade,
  scheduled_at timestamptz not null,
  purge_after timestamptz not null,
  constraint arnite_deletion_full_grace check (purge_after = scheduled_at + interval '168 hours')
);
create index arnite_deletion_grace_due on arnite_private.account_deletion_grace (purge_after, user_id);
alter table arnite_private.account_deletion_grace enable row level security;
revoke all on arnite_private.account_deletion_grace from public, anon, authenticated, service_role, supabase_auth_admin;

-- A future private wrapper must first validate a fresh, single-use schedule
-- proof. It must also block normal pending requests and revoke old sessions in
-- the same transaction. This helper itself is deliberately not an endpoint.
create function arnite_private.schedule_account_erasure(actor_id uuid)
returns timestamptz language plpgsql set search_path = '' as $$
declare
  now_at timestamptz;
  deadline timestamptz;
begin
  perform 1 from auth.users where id=actor_id for update;
  if not found then return null; end if;
  select purge_after into deadline from arnite_private.account_deletion_grace where user_id=actor_id;
  if found then return deadline; end if;
  now_at := pg_catalog.clock_timestamp();
  insert into arnite_private.account_deletion_grace(user_id,scheduled_at,purge_after)
    values(actor_id,now_at,now_at+interval '168 hours') returning purge_after into deadline;
  return deadline;
end;
$$;

-- The future wrapper must consume a distinct, fresh recovery proof. Lock
-- ordering matches scheduling and finalization. Read the clock AFTER waiting.
create function arnite_private.cancel_account_erasure(actor_id uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform 1 from auth.users where id=actor_id for update;
  if not found then return false; end if;
  delete from arnite_private.account_deletion_grace
   where user_id=actor_id and purge_after>pg_catalog.clock_timestamp();
  return found;
end;
$$;

-- A worker may use this only in the SAME transaction as eventual erasure,
-- while holding the account lock. No claim token survives commit. A failed
-- erasure rolls back, like any other failed attempt, leaving the due row intact.
create function arnite_private.lock_due_account_erasure(actor_id uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform 1 from auth.users where id=actor_id for update;
  if not found then return false; end if;
  perform 1 from arnite_private.account_deletion_grace
   where user_id=actor_id and purge_after<=pg_catalog.clock_timestamp();
  return found;
end;
$$;
revoke all on function arnite_private.schedule_account_erasure(uuid),
  arnite_private.cancel_account_erasure(uuid),arnite_private.lock_due_account_erasure(uuid)
  from public, anon, authenticated, service_role, supabase_auth_admin;

-- If this prototype is loaded in a disposable environment, remove the old
-- direct erasure grant. The unfinished grace path must never coexist with an
-- immediately callable finalizer.
revoke execute on function public.arnite_finalize_self_deletion(uuid,uuid,uuid) from service_role;
commit;
