-- Separate read-only status proposal; no consent, credentials or vault contents exposed.
begin;
create function arnite_private.drive_gateway_status(owner_arg uuid,session_arg uuid,proof_at bigint)
returns text language plpgsql security definer set search_path='' as $$
declare r arnite_private.drive_oauth_state; now_seconds bigint:=floor(extract(epoch from statement_timestamp()))::bigint;
begin
 if proof_at is null or proof_at<now_seconds-300 or proof_at>now_seconds+10 then raise insufficient_privilege;end if;
 perform 1 from arnite_private.coowner_config c where c.singleton and c.creator=owner_arg for share;
 if not found then raise insufficient_privilege;end if;
 select s.factor_id into strict r.factor_id from auth.sessions s where s.id=session_arg and s.user_id=owner_arg;
 if r.factor_id is null then raise insufficient_privilege;end if;
 r.owner_id:=owner_arg;r.session_id:=session_arg;
 r.proof_expires_at:=least(statement_timestamp()+interval '5 minutes',to_timestamp(proof_at)+interval '5 minutes');
 r.expires_at:=r.proof_expires_at;
 perform arnite_private.drive_callback_check(r);
 -- Status is only evidence of a stored encrypted authorization, not ongoing Google
 -- validity, folder access, or a successful photo/backup operation.
 if exists(select 1 from arnite_private.drive_oauth_vault v where v.owner_id=owner_arg) then return 'authorization-saved';end if;
 if exists(select 1 from arnite_private.drive_oauth_vault) then raise insufficient_privilege;end if;
 if exists(select 1 from arnite_private.drive_oauth_state s where s.expires_at>statement_timestamp()
   and s.proof_expires_at>statement_timestamp()) then return 'pending';end if;
 return 'not-connected';
end $$;
revoke all on function arnite_private.drive_gateway_status(uuid,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function arnite_private.drive_gateway_status(uuid,uuid,bigint) to arnite_drive_gateway;
commit;
