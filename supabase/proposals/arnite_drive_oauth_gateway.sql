-- Test-only gateway role proposal. Never apply this file or enable LOGIN without reviewed rollout.
begin;
create function arnite_private.drive_gateway_start(owner_arg uuid,session_arg uuid,proof_at bigint,digest_arg text,browser_arg text,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare r arnite_private.drive_oauth_state; now_seconds bigint:=floor(extract(epoch from statement_timestamp()))::bigint;
begin
 if proof_at is null or proof_at<now_seconds-300 or proof_at>now_seconds+10 then raise insufficient_privilege; end if;
 perform 1 from arnite_private.coowner_config c where c.singleton and c.creator=owner_arg for update;
 if not found then raise insufficient_privilege; end if;
 select s.factor_id into strict r.factor_id from auth.sessions s where s.id=session_arg and s.user_id=owner_arg;
 if r.factor_id is null then raise insufficient_privilege; end if;
 r.owner_id:=owner_arg;r.session_id:=session_arg;
 r.proof_expires_at:=least(statement_timestamp()+interval '5 minutes',to_timestamp(proof_at)+interval '5 minutes');
 r.expires_at:=r.proof_expires_at;
 -- Existing locked callback check verifies live native user, pinned original owner and exact factor.
 perform arnite_private.drive_callback_check(r);
 if exists(select 1 from arnite_private.drive_oauth_vault) then raise insufficient_privilege; end if;
 delete from arnite_private.drive_oauth_state where expires_at<=statement_timestamp() or proof_expires_at<=statement_timestamp();
 if exists(select 1 from arnite_private.drive_oauth_state) then raise insufficient_privilege; end if;
 insert into arnite_private.drive_oauth_state(digest,owner_id,session_id,browser_digest,expires_at,state_ciphertext,factor_id,proof_expires_at)
 values(digest_arg,owner_arg,session_arg,browser_arg,r.expires_at,cipher_arg,r.factor_id,r.proof_expires_at);
end $$;
revoke all on function arnite_private.drive_gateway_start(uuid,uuid,bigint,text,text,text) from public,anon,authenticated,service_role;
-- Future dedicated server-only principal; NOLOGIN until a separately approved provisioning step.
create role arnite_drive_gateway nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
alter role arnite_drive_gateway set statement_timeout='3s';
alter role arnite_drive_gateway set lock_timeout='2s';
alter role arnite_drive_gateway set idle_in_transaction_session_timeout='5s';
alter role arnite_drive_gateway set search_path='';
grant usage on schema arnite_private to arnite_drive_gateway;
grant execute on function arnite_private.drive_gateway_start(uuid,uuid,bigint,text,text,text) to arnite_drive_gateway;
grant execute on function arnite_private.drive_callback_lookup(text,text) to arnite_drive_gateway;
grant execute on function arnite_private.drive_callback_consume(text,text,text,uuid,uuid,uuid) to arnite_drive_gateway;
grant execute on function arnite_private.drive_callback_vault_insert(text,text,uuid,uuid,uuid,text,integer,text) to arnite_drive_gateway;
-- No SELECT on any private table, no direct callback check, no arbitrary provider operations.
commit;
