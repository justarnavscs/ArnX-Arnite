-- REVIEW ONLY. Do not run automatically. Installs only Boolean readiness.
-- No role, table, schema, user, RLS or page-function grants are added.
BEGIN;
DO $phase$
BEGIN
 IF pg_catalog.to_regprocedure('public.arnite_staff_directory_page(text,text,text,text,integer,integer)') IS NOT NULL OR
    pg_catalog.to_regprocedure('arnite_private.staff_directory_page(text,text,text,text,integer,integer)') IS NOT NULL THEN
   RAISE EXCEPTION 'Unexpected existing staff directory page functions; review separately';
 END IF;
END $phase$;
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
  IF (r='owner' AND arnite_private.coowner_live_proof(actor,false) IS DISTINCT FROM true)
      OR (r='co_owner' AND arnite_private.coowner_access() IS DISTINCT FROM true)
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
DO $phase$
DECLARE f record; p pg_catalog.pg_proc%ROWTYPE; sig text;
BEGIN
 IF NOT pg_catalog.has_schema_privilege('authenticated','arnite_private','USAGE') OR
    NOT pg_catalog.has_schema_privilege('authenticated','public','USAGE') THEN
   RAISE EXCEPTION 'Existing authenticated schema usage missing; do not widen it';
 END IF;
 FOR f IN SELECT * FROM (VALUES
    ('arnite_private.staff_directory_ready()',true),
    ('public.arnite_staff_directory_ready()',false)
 ) AS expected(signature,definer) LOOP
   sig:=f.signature;
   SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid=pg_catalog.to_regprocedure(sig);
   IF NOT FOUND OR p.proowner IS DISTINCT FROM (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user)
     OR p.prosecdef IS DISTINCT FROM f.definer OR p.provolatile<>'s'
     OR NOT coalesce('search_path=""'=ANY(p.proconfig),false)
     OR NOT pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')
     OR pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')
   THEN RAISE EXCEPTION 'Staff directory function catalog invariant failed: %',sig;
   END IF;
 END LOOP;
END $phase$;
DO $phase$
BEGIN
 IF pg_catalog.to_regprocedure('public.arnite_staff_directory_page(text,text,text,text,integer,integer)') IS NOT NULL OR
    pg_catalog.to_regprocedure('arnite_private.staff_directory_page(text,text,text,text,integer,integer)') IS NOT NULL THEN
   RAISE EXCEPTION 'Unexpected existing staff directory page functions; review separately';
 END IF;
END $phase$;
COMMIT;
