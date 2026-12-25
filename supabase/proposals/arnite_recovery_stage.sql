-- Proposal only, no migration, no public RPC or database restore operation.
-- A verified offline runner writes the receipt only after signed manifest, full
-- age authentication and pg archive inspection. Browser/service_role cannot.
create table arnite_private.recovery_stage_receipts(
 receipt uuid primary key,
 archive_id text not null check(archive_id ~ '^[a-z][a-z0-9_-]{7,63}$'),
 manifest_sha text not null check(manifest_sha ~ '^[a-f0-9]{64}$'),
 ciphertext_sha text not null check(ciphertext_sha ~ '^[a-f0-9]{64}$'),
 source_id text not null,
 isolated_target_id text not null check(isolated_target_id<>source_id),
 verified_at timestamptz not null,
 constraint bounded_target check(isolated_target_id ~ '^[a-z][a-z0-9_-]{7,63}$')
);
create table arnite_private.recovery_stage_intents(
 receipt uuid primary key references arnite_private.recovery_stage_receipts(receipt),
 actor uuid not null,
 requested_at timestamptz not null default statement_timestamp(),
 status text not null default 'isolated-rehearsal-requested' check(status='isolated-rehearsal-requested')
);
alter table arnite_private.recovery_stage_receipts enable row level security;
alter table arnite_private.recovery_stage_intents enable row level security;
revoke all on table arnite_private.recovery_stage_receipts,arnite_private.recovery_stage_intents from public,anon,authenticated,service_role;
create function arnite_private.request_isolated_rehearsal(receipt_id uuid, reviewed_manifest_sha text) returns uuid
language plpgsql security definer set search_path='' as $$
declare operator uuid; actual_sha text; checked_at timestamptz;
begin
 operator:=arnite_private.require_recovery_operator();
 select r.manifest_sha,r.verified_at into actual_sha,checked_at from arnite_private.recovery_stage_receipts r where r.receipt=receipt_id for update;
 if actual_sha is distinct from reviewed_manifest_sha or checked_at is null or checked_at>statement_timestamp() or checked_at<statement_timestamp()-interval '10 minutes' then
  raise insufficient_privilege;
 end if;
 -- Single use, unique receipt; no source or target parameter supplied by browser.
 insert into arnite_private.recovery_stage_intents(receipt,actor) values(receipt_id,operator);
 return receipt_id;
end $$;
revoke all on function arnite_private.request_isolated_rehearsal(uuid,text) from public,anon,authenticated,service_role;
