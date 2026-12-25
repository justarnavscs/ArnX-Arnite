-- Private disabled proposal. Requires arnite_private_audit_v1.sql first.
-- Installation and source hook activation require separate reviewed migrations.
begin;
create table arnite_audit_v1.mirror_config(
 singleton boolean primary key check(singleton),
 enabled boolean not null default false,
 ref_key bytea check(ref_key is null or octet_length(ref_key)=32),
 check(not enabled or ref_key is not null)
);
insert into arnite_audit_v1.mirror_config(singleton) values(true);
create table arnite_audit_v1.mirror_ordinals(
 lane text not null check(lane in ('admin','staff')),
 ordinal bigint not null check(ordinal between 1 and 9007199254740991),
 event_seq bigint not null unique references arnite_audit_v1.events(seq),
 primary key(lane,ordinal)
);
create table arnite_audit_v1.mirror_nonces(
 nonce uuid primary key, expires_at timestamptz not null
);
create index mirror_nonce_expiry on arnite_audit_v1.mirror_nonces(expires_at,nonce);
alter table arnite_audit_v1.mirror_config enable row level security;
alter table arnite_audit_v1.mirror_ordinals enable row level security;
alter table arnite_audit_v1.mirror_nonces enable row level security;
revoke all on arnite_audit_v1.mirror_config,arnite_audit_v1.mirror_ordinals,arnite_audit_v1.mirror_nonces from public,anon,authenticated,service_role;
create trigger mirror_immutable before update or delete on arnite_audit_v1.mirror_ordinals for each statement execute function arnite_audit_v1.reject_mutation();
create trigger mirror_immutable_truncate before truncate on arnite_audit_v1.mirror_ordinals for each statement execute function arnite_audit_v1.reject_mutation();

-- Must start with an empty ledger. No implicit historical copying or ordinal gaps.
do $$ begin if exists(select 1 from arnite_audit_v1.events) then raise exception 'review historical projection separately'; end if; end $$;
create function arnite_audit_v1.project_event() returns trigger language plpgsql security definer set search_path='' as $$
declare l text; n bigint;
begin
 l:=case when new.source='staff_auth' then 'staff' when new.kind in ('ban','suspend','unblock','role_change','publish','push_send','delete') then 'admin' else null end;
 if l is not null then
   -- Ledger append serializes on the canonical config row; bounded indexed tail.
   select ordinal into n from arnite_audit_v1.mirror_ordinals where lane=l order by ordinal desc limit 1;
   insert into arnite_audit_v1.mirror_ordinals values(l,coalesce(n,0)+1,new.seq);
 end if;
 return new;
end $$;
revoke all on function arnite_audit_v1.project_event() from public,anon,authenticated,service_role;
create trigger mirror_project_event after insert on arnite_audit_v1.events for each row execute function arnite_audit_v1.project_event();

-- HMAC-SHA256 with a private fixed-length random key and domain separation.
-- No crypto extension or permission enlargement; only callable inside source hook.
create function arnite_audit_v1.actor_ref(p_key bytea,p_id uuid) returns text language plpgsql immutable strict set search_path='' as $$
declare i smallint; inner_pad bytea:=decode(repeat('36',64),'hex'); outer_pad bytea:=decode(repeat('5c',64),'hex');
begin
 if octet_length(p_key)<>32 then raise invalid_parameter_value; end if;
 for i in 0..31 loop
  inner_pad:=set_byte(inner_pad,i,get_byte(inner_pad,i)#get_byte(p_key,i));
  outer_pad:=set_byte(outer_pad,i,get_byte(outer_pad,i)#get_byte(p_key,i));
 end loop;
 return encode(sha256(outer_pad||sha256(inner_pad||convert_to('arnite-audit-account-v1:'||p_id::text,'UTF8'))),'hex');
end $$;
revoke all on function arnite_audit_v1.actor_ref(bytea,uuid) from public,anon,authenticated,service_role;

-- Only actual native moderation audit transitions supply the event, actor, target
-- and timestamps. Source trigger is dormant until explicitly enabled. No history
-- invented for operations prepared before activation: a later confirmation is valid.
create function arnite_audit_v1.capture_native_moderation() returns trigger language plpgsql security definer set search_path='' as $$
declare cfg arnite_audit_v1.mirror_config%rowtype; k text; at_time timestamptz;
begin
 select * into cfg from arnite_audit_v1.mirror_config where singleton;
 if cfg.enabled is distinct from true then return new; end if;
 if tg_op='INSERT' and new.phase='prepared' then at_time:=new.requested_at;
 elsif tg_op='UPDATE' and old.phase='prepared' and new.phase='confirmed'
   and (old.request_id,old.actor_id,old.target_id,old.operation,old.requested_at)
   is not distinct from (new.request_id,new.actor_id,new.target_id,new.operation,new.requested_at)
 then at_time:=new.confirmed_at;
 else raise invalid_parameter_value; end if;
 k:=case new.operation when 'banned' then 'ban' when 'suspended' then 'suspend' when 'cleared' then 'unblock' end;
 perform arnite_audit_v1.append_event('moderation',new.request_id,k,new.phase,at_time,
 arnite_audit_v1.actor_ref(cfg.ref_key,new.actor_id),arnite_audit_v1.actor_ref(cfg.ref_key,new.target_id));
 return new;
end $$;
revoke all on function arnite_audit_v1.capture_native_moderation() from public,anon,authenticated,service_role;
create trigger arnite_audit_capture_moderation after insert or update on arnite_private.general_moderation_audit
 for each row execute function arnite_audit_v1.capture_native_moderation();

-- Atomic cross-process replay claim; trusted DB time controls expiry, not caller.
-- Bound cleanup and in-flight work; no grants and no broad service-role RPC.
create function arnite_audit_v1.claim_mirror_nonce(p_nonce uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare allowed boolean; now_at timestamptz:=statement_timestamp(); affected integer;
begin
 select enabled into allowed from arnite_audit_v1.mirror_config where singleton for update;
 if allowed is distinct from true or p_nonce is null then return false; end if;
 delete from arnite_audit_v1.mirror_nonces where nonce in (
 select nonce from arnite_audit_v1.mirror_nonces where expires_at<=now_at order by expires_at,nonce limit 256);
 if (select count(*) from (select 1 from arnite_audit_v1.mirror_nonces limit 1024) bounded)>=1024 then return false; end if;
 insert into arnite_audit_v1.mirror_nonces values(p_nonce,now_at+interval '180 seconds') on conflict do nothing;
 get diagnostics affected=row_count;
 return affected=1;
end $$;
revoke all on function arnite_audit_v1.claim_mirror_nonce(uuid) from public,anon,authenticated,service_role;

create function arnite_audit_v1.read_mirror_projection(p_lane text,p_after bigint,p_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare allowed boolean; result jsonb;
begin
 select enabled into allowed from arnite_audit_v1.mirror_config where singleton;
 if allowed is distinct from true then raise insufficient_privilege; end if;
 if p_lane is null or p_lane not in ('admin','staff') or p_after is null or p_after not between 0 and 9007199254740991 or p_limit is null or p_limit not between 1 and 100 then raise invalid_parameter_value; end if;
 select coalesce(jsonb_agg(jsonb_build_object('seq',x.ordinal,'at',x.happened_us/1000,'kind',x.kind,'phase',x.phase,'actor',x.actor_ref,'target',x.target_ref,'hash',encode(x.event_hash,'hex')) order by x.ordinal),'[]'::jsonb) into result
 from (select o.ordinal,e.happened_us,e.kind,e.phase,e.actor_ref,e.target_ref,e.event_hash
 from arnite_audit_v1.mirror_ordinals o join arnite_audit_v1.events e on e.seq=o.event_seq
 where o.lane=p_lane and o.ordinal>p_after order by o.ordinal limit p_limit) x;
 return result;
end $$;
revoke all on function arnite_audit_v1.read_mirror_projection(text,bigint,integer) from public,anon,authenticated,service_role;
commit;
