-- Isolated follow-on to arnite_drive_oauth_custody.sql; deliberately ungranted.
-- Only a future dedicated server identity may execute callback functions; never browser or service_role.
begin;
alter table arnite_private.drive_oauth_state add column factor_id uuid not null,
 add column proof_expires_at timestamptz not null;

-- Fresh native signed proof at initiation; persist exact factor and deadline, not bearer token.
create or replace function arnite_private.drive_state_insert(digest_arg text,browser_arg text,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
 fact uuid; proof_at bigint; deadline timestamptz;
begin
 select s.factor_id into strict fact from auth.sessions s where s.id=sid and s.user_id=actor;
 if fact is null then raise insufficient_privilege; end if;
 select max(case when jsonb_typeof(e.value->'timestamp')='number' and e.value->>'timestamp' ~ '^[0-9]{1,10}$'
 then (e.value->>'timestamp')::bigint end) into proof_at
 from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr')='array' then auth.jwt()->'amr' else '[]'::jsonb end) e
 where e.value->>'method'='totp';
 if proof_at is null then raise insufficient_privilege; end if;
 deadline:=least(statement_timestamp()+interval '5 minutes',to_timestamp(proof_at)+interval '5 minutes');
 if deadline<=statement_timestamp() then raise insufficient_privilege; end if;
 if exists(select 1 from arnite_private.drive_oauth_vault) then raise insufficient_privilege; end if;
 delete from arnite_private.drive_oauth_state where expires_at<=statement_timestamp() or proof_expires_at<=statement_timestamp();
 if exists(select 1 from arnite_private.drive_oauth_state) then raise insufficient_privilege; end if;
 insert into arnite_private.drive_oauth_state(digest,owner_id,session_id,browser_digest,expires_at,state_ciphertext,factor_id,proof_expires_at)
 values(digest_arg,actor,sid,browser_arg,deadline,cipher_arg,fact,deadline);
end $$;

-- No request bearer; bound state identifies exact original owner, live session, and enrolled factor.
-- Caller has already locked the creator config and state. Lock provider rows for simultaneous revocation.
create function arnite_private.drive_callback_check(row_arg arnite_private.drive_oauth_state)
returns void language plpgsql security definer set search_path='' as $$
begin
 if row_arg.owner_id is null or row_arg.expires_at<=statement_timestamp() or row_arg.proof_expires_at<=statement_timestamp() then raise insufficient_privilege; end if;
 perform 1 from arnite_private.coowner_config c join public.arnite_profiles p on p.id=c.creator
 join auth.users u on u.id=p.id and p.email=u.email
 join auth.sessions s on s.user_id=u.id and s.id=row_arg.session_id
 join auth.mfa_factors f on f.user_id=u.id and f.id=s.factor_id and f.id=row_arg.factor_id
 where c.singleton and c.creator=row_arg.owner_id and p.role='owner' and s.aal::text='aal2'
 and s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp())
 and f.status::text='verified' and f.factor_type::text='totp' and u.deleted_at is null
 and u.is_anonymous is false and u.email_confirmed_at is not null
 and (u.banned_until is null or u.banned_until<=statement_timestamp()) for share of p,u,s,f;
 if not found then raise insufficient_privilege; end if;
end $$;

create function arnite_private.drive_callback_lookup(digest_arg text,browser_arg text)
returns table(owner_id uuid,session_id uuid,factor_id uuid,proof_expires_at timestamptz)
language plpgsql security definer set search_path='' as $$
declare r arnite_private.drive_oauth_state;
begin
 perform 1 from arnite_private.coowner_config c where c.singleton for update;
 select s.* into r from arnite_private.drive_oauth_state s where s.digest=digest_arg and s.browser_digest=browser_arg
 and s.receipt_digest is null for update;
 if not found then raise insufficient_privilege; end if;
 perform arnite_private.drive_callback_check(r);
 return query select r.owner_id,r.session_id,r.factor_id,r.proof_expires_at;
end $$;

create function arnite_private.drive_callback_consume(digest_arg text,browser_arg text,receipt_arg text,
 owner_arg uuid,session_arg uuid,factor_arg uuid)
returns text language plpgsql security definer set search_path='' as $$
declare r arnite_private.drive_oauth_state;
begin
 if receipt_arg is null or receipt_arg !~ '^[A-Za-z0-9_-]{43}$' then raise insufficient_privilege; end if;
 perform 1 from arnite_private.coowner_config c where c.singleton for update;
 select s.* into r from arnite_private.drive_oauth_state s where s.digest=digest_arg and s.browser_digest=browser_arg
 and s.owner_id=owner_arg and s.session_id=session_arg and s.factor_id=factor_arg and s.receipt_digest is null for update;
 if not found or r.state_ciphertext is null then raise insufficient_privilege; end if;
 perform arnite_private.drive_callback_check(r);
 update arnite_private.drive_oauth_state set state_ciphertext=null,receipt_digest=receipt_arg where digest=digest_arg;
 return r.state_ciphertext;
end $$;

create function arnite_private.drive_callback_vault_insert(receipt_arg text,browser_arg text,
 owner_arg uuid,session_arg uuid,factor_arg uuid,subject_arg text,key_version_arg integer,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare r arnite_private.drive_oauth_state;
begin
 perform 1 from arnite_private.coowner_config c where c.singleton for update;
 select s.* into r from arnite_private.drive_oauth_state s where s.receipt_digest=receipt_arg and s.browser_digest=browser_arg
 and s.owner_id=owner_arg and s.session_id=session_arg and s.factor_id=factor_arg for update;
 if not found then raise insufficient_privilege; end if;
 perform arnite_private.drive_callback_check(r);
 delete from arnite_private.drive_oauth_state where digest=r.digest;
 insert into arnite_private.drive_oauth_vault(owner_id,subject,key_version,refresh_ciphertext) values(r.owner_id,subject_arg,key_version_arg,cipher_arg);
end $$;
revoke all on function arnite_private.drive_state_insert(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_callback_check(arnite_private.drive_oauth_state) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_callback_lookup(text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_callback_consume(text,text,text,uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_callback_vault_insert(text,text,uuid,uuid,uuid,text,integer,text) from public,anon,authenticated,service_role;
-- Replace the old JWT-bound experimental consumption path entirely.
drop function arnite_private.drive_state_consume(text,text,text);
drop function arnite_private.drive_vault_insert(text,text,text,integer,text);
commit;
