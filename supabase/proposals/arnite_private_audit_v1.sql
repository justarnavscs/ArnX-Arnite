-- Disabled private fixture/proposal. Not an automatic migration.
-- No roles, grants, public RPCs, source triggers, account reads or exporter are installed.
begin;
create schema arnite_audit_v1;
revoke all on schema arnite_audit_v1 from public,anon,authenticated,service_role;
create table arnite_audit_v1.config(
 singleton boolean primary key check(singleton), enabled boolean not null default false
);
insert into arnite_audit_v1.config(singleton) values(true);
create table arnite_audit_v1.events(
 seq bigint primary key check(seq>0),
 source text not null check(source in ('moderation','content','push','staff_auth','account')),
 source_event_id uuid not null, -- opaque event identifier, never an account UID
 kind text not null check(kind in ('ban','suspend','unblock','role_change','publish','push_send','login','logout','factor_enroll','factor_revoke','signup','delete')),
 phase text not null check(phase in ('prepared','confirmed','failed')),
 happened_us bigint not null check(happened_us between 0 and 9007199254740991),
 actor_ref text check(actor_ref ~ '^[0-9a-f]{64}$'),
 target_ref text check(target_ref ~ '^[0-9a-f]{64}$'),
 payload text not null, prev_hash bytea not null check(octet_length(prev_hash)=32),
 event_hash bytea not null check(octet_length(event_hash)=32),
 unique(source,source_event_id,phase),
 check((source='moderation' and kind in ('ban','suspend','unblock','role_change')) or
       (source='content' and kind='publish') or (source='push' and kind='push_send') or
       (source='staff_auth' and kind in ('login','logout','factor_enroll','factor_revoke') and phase='confirmed') or
       (source='account' and kind in ('signup','delete') and phase='confirmed'))
);
alter table arnite_audit_v1.config enable row level security;
alter table arnite_audit_v1.events enable row level security;
revoke all on arnite_audit_v1.config,arnite_audit_v1.events from public,anon,authenticated,service_role;
create function arnite_audit_v1.reject_mutation() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'Audit history is append only' using errcode='42501'; end; $$;
revoke all on function arnite_audit_v1.reject_mutation() from public,anon,authenticated,service_role;
create trigger immutable_rows before update or delete on arnite_audit_v1.events
for each statement execute function arnite_audit_v1.reject_mutation();
create trigger immutable_truncate before truncate on arnite_audit_v1.events
for each statement execute function arnite_audit_v1.reject_mutation();

-- Trusted source-only projection boundary, no caller can invoke it after installation.
-- Actual source event verification, pseudonym derivation and trusted server timestamps
-- MUST precede invocation; no browser/runtime grants or hooks in this prototype.
create function arnite_audit_v1.append_event(p_source text,p_event uuid,p_kind text,p_phase text,p_at timestamptz,p_actor_ref text,p_target_ref text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare allowed boolean; previous arnite_audit_v1.events%rowtype; existing arnite_audit_v1.events%rowtype;
 next_seq bigint; event_us bigint; serialized text; digest bytea; prior bytea;
begin
 select enabled into allowed from arnite_audit_v1.config where singleton for update;
 if allowed is distinct from true then raise insufficient_privilege; end if;
 if p_source is null or p_event is null or p_kind is null or p_phase is null or p_at is null or
    not isfinite(p_at) or p_at>statement_timestamp()+interval '10 seconds' or p_at<'1970-01-01 00:00:00+00'::timestamptz or
    (p_actor_ref is not null and p_actor_ref !~ '^[0-9a-f]{64}$') or
    (p_target_ref is not null and p_target_ref !~ '^[0-9a-f]{64}$') then raise invalid_parameter_value; end if;
 event_us:=(extract(epoch from p_at)*1000000)::bigint;
 select * into existing from arnite_audit_v1.events where source=p_source and source_event_id=p_event and phase=p_phase;
 if found then
   if (existing.kind,existing.happened_us,existing.actor_ref,existing.target_ref)
     is distinct from (p_kind,event_us,p_actor_ref,p_target_ref) then raise unique_violation; end if;
   return jsonb_build_object('seq',existing.seq,'hash',encode(existing.event_hash,'hex'));
 end if;
 select * into previous from arnite_audit_v1.events order by seq desc limit 1;
 next_seq:=coalesce(previous.seq,0)+1;
 prior:=coalesce(previous.event_hash,decode(repeat('00',32),'hex'));
 -- Fixed typed JSON array; canonical bytes are persisted exactly, rather than
 -- reserializing from a different language. Archive verifier checks schema separately.
 serialized:=jsonb_build_array('arnite-audit-v1',next_seq,p_source,p_event::text,p_kind,p_phase,event_us,p_actor_ref,p_target_ref)::text;
 digest:=sha256(prior||convert_to(serialized,'UTF8'));
 insert into arnite_audit_v1.events values(next_seq,p_source,p_event,p_kind,p_phase,event_us,p_actor_ref,p_target_ref,serialized,prior,digest);
 return jsonb_build_object('seq',next_seq,'hash',encode(digest,'hex'));
end; $$;
revoke all on function arnite_audit_v1.append_event(text,uuid,text,text,timestamptz,text,text) from public,anon,authenticated,service_role;
commit;
