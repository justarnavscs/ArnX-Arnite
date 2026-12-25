-- Disabled private proposal; do not install in production.
-- This is a quorum gate, NOT a credential reset or session issuer.
create table arnite_private.owner_recovery_roster (
 singleton boolean primary key default true check(singleton),
 epoch bigint not null default 0,
 enabled boolean not null default false
);
insert into arnite_private.owner_recovery_roster(singleton) values(true);
create table arnite_private.owner_recovery_contacts (
 actor uuid primary key, epoch bigint not null, accepted boolean not null default false,
 delegation_event bigint not null
);
create table arnite_private.owner_recovery_proofs (
 request_id uuid primary key, owner_id uuid not null, expires_at timestamptz not null,
 consumed boolean not null default false
);
-- Only a separately reviewed provider verifier may insert into proofs, after
-- owner email possession, offline one-use secret and provider recovery proof.
create table arnite_private.owner_recovery_requests (
 request_id uuid primary key references arnite_private.owner_recovery_proofs(request_id),
 owner_id uuid not null, epoch bigint not null, starts_at timestamptz not null,
 ready_at timestamptz not null, expires_at timestamptz not null,
 status text not null default 'pending' check(status in ('pending','cancelled','consumed'))
);
create unique index owner_recovery_one_pending on arnite_private.owner_recovery_requests ((true)) where status='pending';
create table arnite_private.owner_recovery_approvals (
 request_id uuid references arnite_private.owner_recovery_requests(request_id),
 actor uuid, session_id uuid not null, factor_id uuid not null,
 delegation_event bigint not null, approved_at timestamptz not null default statement_timestamp(),
 primary key(request_id,actor), unique(request_id,session_id), unique(request_id,factor_id)
);
alter table arnite_private.owner_recovery_roster enable row level security;
alter table arnite_private.owner_recovery_contacts enable row level security;
alter table arnite_private.owner_recovery_proofs enable row level security;
alter table arnite_private.owner_recovery_requests enable row level security;
alter table arnite_private.owner_recovery_approvals enable row level security;
revoke all on arnite_private.owner_recovery_roster,arnite_private.owner_recovery_contacts,
 arnite_private.owner_recovery_proofs,arnite_private.owner_recovery_requests,
 arnite_private.owner_recovery_approvals from public,anon,authenticated,service_role;

create function arnite_private.recovery_contact_live(who uuid,delegation bigint) returns boolean
language plpgsql security definer set search_path='' as $$
declare current_event bigint;
begin
 perform 1 from arnite_private.coowner_config c where c.singleton and c.enabled and c.creator<>who for share;
 if not found then return false; end if;
 perform 1 from public.arnite_profiles p join auth.users u on p.id=u.id and p.email=u.email
 where p.id=who and p.role='co_owner' and u.email_confirmed_at is not null and u.deleted_at is null
 and u.is_anonymous is false and (u.banned_until is null or u.banned_until<=statement_timestamp()) for share of p,u;
 if not found then return false; end if;
 select max(event_id) into current_event from arnite_private.coowner_role_audit where target=who;
 return current_event is not null and current_event=delegation;
end $$;
create function arnite_private.recovery_set_contacts(first_contact uuid,second_contact uuid) returns void
language plpgsql security definer set search_path='' as $$
declare creator_id uuid; a uuid; evt bigint; generation bigint;
begin
 select epoch into generation from arnite_private.owner_recovery_roster where singleton and enabled for update;
 if not found then raise insufficient_privilege; end if;
 select creator into creator_id from arnite_private.coowner_config where singleton for share;
 if auth.uid() is distinct from creator_id or arnite_private.account_policy_allows_access() is distinct from true or
 not exists(select 1 from public.arnite_profiles where id=creator_id and role='owner') then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(creator_id);
 if first_contact is null or second_contact is null or first_contact=second_contact then raise invalid_parameter_value; end if;
 update arnite_private.owner_recovery_requests set status='cancelled' where status='pending';
 update arnite_private.owner_recovery_roster set epoch=epoch+1 where singleton;
 delete from arnite_private.owner_recovery_contacts;
 foreach a in array array[first_contact,second_contact] loop
 select max(event_id) into evt from arnite_private.coowner_role_audit where target=a;
 if arnite_private.recovery_contact_live(a,evt) is distinct from true then raise insufficient_privilege; end if;
 insert into arnite_private.owner_recovery_contacts(actor,epoch,delegation_event) values(a,generation+1,evt);
 end loop;
end $$;
create function arnite_private.recovery_accept_contact(expected_epoch bigint) returns void
language plpgsql security definer set search_path='' as $$
declare a uuid:=auth.uid(); c arnite_private.owner_recovery_contacts%rowtype;
begin
 perform 1 from arnite_private.owner_recovery_roster where singleton and enabled and epoch=expected_epoch for update;
 if not found then raise insufficient_privilege; end if;
 select * into c from arnite_private.owner_recovery_contacts where actor=a and epoch=expected_epoch;
 if not found or arnite_private.recovery_contact_live(a,c.delegation_event) is distinct from true or
 arnite_private.account_policy_allows_access() is distinct from true then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(a);
 update arnite_private.owner_recovery_contacts set accepted=true where actor=a;
end $$;
create function arnite_private.recovery_begin(rid uuid) returns void
language plpgsql security definer set search_path='' as $$
declare generation bigint; creator_id uuid; proof arnite_private.owner_recovery_proofs%rowtype; c record;
begin
 select epoch into generation from arnite_private.owner_recovery_roster where singleton and enabled for update;
 if not found then raise insufficient_privilege; end if;
 select creator into creator_id from arnite_private.coowner_config where singleton for share;
 select * into proof from arnite_private.owner_recovery_proofs where request_id=rid and owner_id=creator_id and not consumed for update;
 if not found or proof.expires_at<statement_timestamp()+interval '25 hours' then raise insufficient_privilege; end if;
 if (select count(*) from arnite_private.owner_recovery_contacts where accepted and epoch=generation)<>2 then raise insufficient_privilege; end if;
 for c in select * from arnite_private.owner_recovery_contacts order by actor loop
 if arnite_private.recovery_contact_live(c.actor,c.delegation_event) is distinct from true then raise insufficient_privilege; end if;
 end loop;
 update arnite_private.owner_recovery_requests set status='cancelled' where status='pending' and expires_at<=statement_timestamp();
 insert into arnite_private.owner_recovery_requests(request_id,owner_id,epoch,starts_at,ready_at,expires_at)
 values(rid,creator_id,generation,statement_timestamp(),statement_timestamp()+interval '24 hours',
 least(proof.expires_at,statement_timestamp()+interval '48 hours'));
end $$;
create function arnite_private.recovery_approve(rid uuid) returns void
language plpgsql security definer set search_path='' as $$
declare a uuid:=auth.uid(); c arnite_private.owner_recovery_contacts%rowtype; r arnite_private.owner_recovery_requests%rowtype;
 sid uuid; fid uuid;
begin
 perform 1 from arnite_private.owner_recovery_roster where singleton and enabled for update;
 if not found then raise insufficient_privilege; end if;
 select * into r from arnite_private.owner_recovery_requests where request_id=rid and status='pending' and expires_at>statement_timestamp() for update;
 if not found then raise insufficient_privilege; end if;
 select * into c from arnite_private.owner_recovery_contacts where actor=a and accepted and epoch=r.epoch;
 if not found or a=r.owner_id or arnite_private.recovery_contact_live(a,c.delegation_event) is distinct from true or
 arnite_private.account_policy_allows_access() is distinct from true then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(a);
 sid:=(auth.jwt()->>'session_id')::uuid;
 select factor_id into fid from auth.sessions where id=sid and user_id=a;
 insert into arnite_private.owner_recovery_approvals(request_id,actor,session_id,factor_id,delegation_event)
 values(rid,a,sid,fid,c.delegation_event);
end $$;
create function arnite_private.recovery_consume(rid uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare generation bigint; r arnite_private.owner_recovery_requests%rowtype; p record; creator_id uuid;
begin
 select epoch into generation from arnite_private.owner_recovery_roster where singleton and enabled for update;
 if not found then raise insufficient_privilege; end if;
 select creator into creator_id from arnite_private.coowner_config where singleton for share;
 select * into r from arnite_private.owner_recovery_requests where request_id=rid and status='pending'
 and epoch=generation and owner_id=creator_id and ready_at<=statement_timestamp() and expires_at>statement_timestamp() for update;
 if not found then raise insufficient_privilege; end if;
 perform 1 from public.arnite_profiles where id=creator_id and role='owner' for share;
 if not found then raise insufficient_privilege; end if;
 perform 1 from arnite_private.owner_recovery_proofs where request_id=rid and owner_id=creator_id and not consumed and expires_at>statement_timestamp() for update;
 if not found then raise insufficient_privilege; end if;
 if (select count(*) from arnite_private.owner_recovery_approvals where request_id=rid)<>2 then raise insufficient_privilege; end if;
 for p in select a.*,c.accepted,c.epoch,c.delegation_event as current_delegation from arnite_private.owner_recovery_approvals a
 left join arnite_private.owner_recovery_contacts c on a.actor=c.actor where a.request_id=rid order by a.actor loop
 if p.accepted is distinct from true or p.epoch is distinct from generation or p.delegation_event is distinct from p.current_delegation
 or arnite_private.recovery_contact_live(p.actor,p.delegation_event) is distinct from true then raise insufficient_privilege; end if;
 perform 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id
 where s.id=p.session_id and s.user_id=p.actor and s.factor_id=p.factor_id and s.aal::text='aal2' and s.oauth_client_id is null
 and (s.not_after is null or s.not_after>statement_timestamp()) and f.status::text='verified' and f.factor_type::text='totp'
 for share of s,f;
 if not found then raise insufficient_privilege; end if;
 end loop;
 update arnite_private.owner_recovery_proofs set consumed=true where request_id=rid;
 update arnite_private.owner_recovery_requests set status='consumed' where request_id=rid;
 -- This returns only the pinned UUID to a future separately reviewed internal provider adapter.
 return creator_id;
end $$;
revoke all on function arnite_private.recovery_contact_live(uuid,bigint),
 arnite_private.recovery_set_contacts(uuid,uuid),arnite_private.recovery_accept_contact(bigint),
 arnite_private.recovery_begin(uuid),arnite_private.recovery_approve(uuid),
 arnite_private.recovery_consume(uuid) from public,anon,authenticated,service_role;

create function arnite_private.recovery_cancel(rid uuid) returns void
language plpgsql security definer set search_path='' as $$
declare creator_id uuid;
begin
 perform 1 from arnite_private.owner_recovery_roster where singleton for update;
 select creator into creator_id from arnite_private.coowner_config where singleton for share;
 if auth.uid() is distinct from creator_id or arnite_private.account_policy_allows_access() is distinct from true or
 not exists(select 1 from public.arnite_profiles where id=creator_id and role='owner') then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(creator_id);
 update arnite_private.owner_recovery_requests set status='cancelled' where request_id=rid and status='pending' and owner_id=creator_id;
end $$;
revoke all on function arnite_private.recovery_cancel(uuid) from public,anon,authenticated,service_role;

-- Minimal private tamper-resistant transition ledger; no identity proof or secret material.
create table arnite_private.owner_recovery_audit (
 event_id bigint generated always as identity primary key, at timestamptz not null default statement_timestamp(),
 actor uuid, request_id uuid, contact_id uuid, event text not null
 check(event in ('request_pending','request_cancelled','request_consumed','contact_invited','contact_accepted','contact_removed','contact_approved'))
);
alter table arnite_private.owner_recovery_audit enable row level security;
revoke all on arnite_private.owner_recovery_audit from public,anon,authenticated,service_role;
create trigger owner_recovery_audit_no_mutation before update or delete or truncate on arnite_private.owner_recovery_audit
for each statement execute function arnite_private.coowner_audit_immutable();
create function arnite_private.recovery_audit_transition() returns trigger
language plpgsql security definer set search_path='' as $$
declare ev text; rid uuid; contact uuid;
begin
 if tg_table_name='owner_recovery_requests' then
  if tg_op='UPDATE' and new.status=old.status then return new; end if;
  rid:=new.request_id; ev:='request_'||new.status;
 elsif tg_table_name='owner_recovery_contacts' then
  if tg_op='INSERT' then contact:=new.actor; ev:='contact_invited';
  elsif tg_op='DELETE' then contact:=old.actor; ev:='contact_removed';
  elsif new.accepted and not old.accepted then contact:=new.actor; ev:='contact_accepted';
  else return new; end if;
 elsif tg_table_name='owner_recovery_approvals' then
  rid:=new.request_id; contact:=new.actor; ev:='contact_approved';
 else raise insufficient_privilege; end if;
 insert into arnite_private.owner_recovery_audit(actor,request_id,contact_id,event) values(auth.uid(),rid,contact,ev);
 if tg_op='DELETE' then return old; end if; return new;
end $$;
revoke all on function arnite_private.recovery_audit_transition() from public,anon,authenticated,service_role;
create trigger owner_recovery_request_audit after insert or update of status on arnite_private.owner_recovery_requests
for each row execute function arnite_private.recovery_audit_transition();
create trigger owner_recovery_contact_audit after insert or update of accepted or delete on arnite_private.owner_recovery_contacts
for each row execute function arnite_private.recovery_audit_transition();
create trigger owner_recovery_approval_audit after insert on arnite_private.owner_recovery_approvals
for each row execute function arnite_private.recovery_audit_transition();
