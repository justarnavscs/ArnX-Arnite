-- Disabled role contract only, not an automatic migration.
-- Do NOT set a password, LOGIN, membership, or auth role in this proposal.
begin;
create role arnite_audit_reader nologin nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls;
alter role arnite_audit_reader set statement_timeout='3s';
alter role arnite_audit_reader set lock_timeout='2s';
alter role arnite_audit_reader set idle_in_transaction_session_timeout='5s';
alter role arnite_audit_reader set search_path='';
grant usage on schema arnite_audit_v1 to arnite_audit_reader;
grant execute on function arnite_audit_v1.claim_mirror_nonce(uuid),arnite_audit_v1.read_mirror_projection(text,bigint,integer) to arnite_audit_reader;
-- Explicitly deny all owned/privileged tables and every writer function.
revoke all on all tables in schema arnite_audit_v1 from arnite_audit_reader;
revoke all on function arnite_audit_v1.append_event(text,uuid,text,text,timestamptz,text,text),
 arnite_audit_v1.actor_ref(bytea,uuid),
 arnite_audit_v1.project_event(),
 arnite_audit_v1.capture_native_moderation(),
 arnite_audit_v1.reject_mutation() from arnite_audit_reader;
commit;
