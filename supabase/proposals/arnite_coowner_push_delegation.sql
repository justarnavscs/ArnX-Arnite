-- Draft / never applied by agent. Service-only Co-owner browser broadcasts.
BEGIN;
CREATE TABLE arnite_private.coowner_push_claims(
 request_id uuid PRIMARY KEY REFERENCES arnite_private.push_broadcasts(id) ON DELETE CASCADE,
 actor_id uuid NOT NULL
);
ALTER TABLE arnite_private.coowner_push_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON arnite_private.coowner_push_claims FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.arnite_claim_coowner_push(actor uuid,session_ref uuid,proof_at bigint,request_id uuid)
RETURNS TABLE(endpoint text,p256dh text,auth_secret text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE now_seconds bigint:=floor(extract(epoch FROM statement_timestamp()))::bigint;
BEGIN
 IF actor IS NULL OR session_ref IS NULL OR request_id IS NULL OR proof_at IS NULL
    OR proof_at<now_seconds-300 OR proof_at>now_seconds+10 THEN
   RAISE SQLSTATE 'PT428' USING message='Fresh authenticator required';
 END IF;
 -- The trusted service API verified the signed JWT before passing these fields.
 -- Independently pin the exact current role, current provider session and verified factor.
 PERFORM 1 FROM arnite_private.coowner_config c
 JOIN public.arnite_profiles p ON p.id=actor AND p.role='co_owner'
 JOIN auth.users u ON u.id=p.id AND u.email=p.email
 JOIN auth.sessions s ON s.user_id=u.id AND s.id=session_ref
 JOIN auth.mfa_factors f ON f.id=s.factor_id AND f.user_id=u.id
 JOIN public.arnite_account_acknowledgments a ON a.user_id=p.id
 JOIN arnite_private.account_policy_config policy ON policy.current_version=a.policy_version
 WHERE c.singleton AND c.enabled AND s.aal::text='aal2' AND s.oauth_client_id IS NULL
 AND (s.not_after IS NULL OR s.not_after>statement_timestamp()) AND f.status::text='verified'
 AND f.factor_type::text='totp' AND u.deleted_at IS NULL AND u.is_anonymous IS FALSE
 AND u.email_confirmed_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp())
 FOR SHARE OF c,p,u,s,f,a,policy;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF public.arnite_canary_phase2_actor_allowed(actor) IS DISTINCT FROM true THEN RAISE insufficient_privilege; END IF;
 -- Exactly the existing site-wide five-minute budget and request ID reservation.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:push:broadcast'));
 DELETE FROM arnite_private.push_broadcasts WHERE created_at<=statement_timestamp()-interval '1 day';
 IF EXISTS(SELECT 1 FROM arnite_private.push_broadcasts b WHERE b.id=arnite_claim_coowner_push.request_id) THEN
  RAISE SQLSTATE 'PT409' USING message='Already attempted';
 END IF;
 IF EXISTS(SELECT 1 FROM arnite_private.push_broadcasts WHERE created_at>statement_timestamp()-interval '5 minutes') THEN
  RAISE SQLSTATE 'PT429' USING message='Please wait before sending another update';
 END IF;
 INSERT INTO arnite_private.push_broadcasts(id) VALUES(request_id);
 INSERT INTO arnite_private.coowner_push_claims(request_id,actor_id) VALUES(request_id,actor);
 RETURN QUERY SELECT s.endpoint,s.p256dh,s.auth_secret FROM arnite_private.push_subscriptions s
 JOIN public.arnite_account_acknowledgments a ON a.user_id=s.user_id
 JOIN arnite_private.account_policy_config c ON c.current_version=a.policy_version
 ORDER BY s.subscribed_at,s.endpoint LIMIT 64;
END $$;
REVOKE ALL ON FUNCTION public.arnite_claim_coowner_push(uuid,uuid,bigint,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.arnite_claim_coowner_push(uuid,uuid,bigint,uuid) TO service_role;

-- Only the service may link a same-actor claim to the immutable observed result.
-- Role changes during a send must not cause retries or discard truthful results.
CREATE FUNCTION public.arnite_record_coowner_push(actor uuid,request_id uuid,attempted_count integer,accepted_count integer,expired_count integer,failed_count integer,cleanup_count integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM arnite_private.coowner_push_claims c
   WHERE c.actor_id=actor AND c.request_id=arnite_record_coowner_push.request_id) THEN
   RAISE insufficient_privilege;
 END IF;
 IF attempted_count IS NULL OR accepted_count IS NULL OR expired_count IS NULL OR failed_count IS NULL OR cleanup_count IS NULL
   OR attempted_count NOT BETWEEN 0 AND 64 OR accepted_count<0 OR expired_count<0 OR failed_count<0
   OR cleanup_count NOT BETWEEN 0 AND 64 OR accepted_count+expired_count+failed_count<>attempted_count THEN
   RAISE invalid_parameter_value;
 END IF;
 UPDATE arnite_private.push_activity p SET result_at=statement_timestamp(),attempted=attempted_count,
   accepted=accepted_count,expired=expired_count,failed=failed_count,cleanup_failures=cleanup_count
 WHERE p.request_id=arnite_record_coowner_push.request_id AND p.result_at IS NULL
 AND p.started_at>statement_timestamp()-interval '1 hour';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.arnite_record_coowner_push(uuid,uuid,integer,integer,integer,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.arnite_record_coowner_push(uuid,uuid,integer,integer,integer,integer,integer) TO service_role;
COMMIT;
