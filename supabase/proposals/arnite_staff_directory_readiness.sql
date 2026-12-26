-- Draft / not installed. The profile relation currently contains only five displayed fields.
-- Preserve all existing restrictive account-policy and canary policies.
BEGIN;
CREATE POLICY arnite_md_directory_read ON public.arnite_profiles
  FOR SELECT TO authenticated
  USING ((SELECT arnite_private.managing_director_access()));

-- Readiness guard prevents reporting the own-row fallback as a complete directory.
-- No identity parameter is accepted. Provider session and all current RLS gates
-- must be satisfied; do not expose user metadata or auth internals.
CREATE FUNCTION arnite_private.staff_directory_ready()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); claims jsonb:=auth.jwt();
  sid text:=claims->>'session_id'; r text;
BEGIN
  IF actor IS NULL OR claims->>'sub' IS DISTINCT FROM actor::text OR
     claims->>'role' IS DISTINCT FROM 'authenticated' OR
     claims->>'is_anonymous' IS DISTINCT FROM 'false' OR claims->>'client_id' IS NOT NULL OR
     sid IS NULL OR sid !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT p.role INTO r FROM public.arnite_profiles p
    JOIN auth.users u ON u.id=p.id AND u.email=p.email
    JOIN auth.sessions s ON s.user_id=u.id AND s.id=sid::uuid
    WHERE p.id=actor AND s.oauth_client_id IS NULL
      AND (s.not_after IS NULL OR s.not_after>statement_timestamp())
      AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL AND u.is_anonymous IS FALSE
      AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp());
  IF r IS NULL OR r NOT IN ('owner','admin','co_owner','managing_director') OR
     arnite_private.account_policy_allows_access() IS DISTINCT FROM true OR
     arnite_private.canary_phase2_access() IS DISTINCT FROM true THEN
    RAISE insufficient_privilege;
  END IF;
  IF (r='co_owner' AND arnite_private.coowner_access() IS DISTINCT FROM true)
      OR (r='managing_director' AND arnite_private.managing_director_access() IS DISTINCT FROM true) THEN
    RAISE SQLSTATE 'PT428' USING message='Verify an active authenticator session';
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION arnite_private.staff_directory_ready() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION arnite_private.staff_directory_ready() TO authenticated;
CREATE FUNCTION public.arnite_staff_directory_ready() RETURNS boolean LANGUAGE sql STABLE
SET search_path='' AS $$ SELECT arnite_private.staff_directory_ready() $$;
REVOKE ALL ON FUNCTION public.arnite_staff_directory_ready() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.arnite_staff_directory_ready() TO authenticated;
COMMIT;
