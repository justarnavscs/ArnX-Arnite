-- REVIEW ONLY. Requires explicit approval after independently verified native
-- session readiness and phase-1 catalog checks. Adds guarded page RPC only.
BEGIN;
DO $phase$
BEGIN
 IF pg_catalog.to_regprocedure('public.arnite_staff_directory_page(text,text,text,text,integer,integer)') IS NOT NULL OR
    pg_catalog.to_regprocedure('arnite_private.staff_directory_page(text,text,text,text,integer,integer)') IS NOT NULL THEN
   RAISE EXCEPTION 'Unexpected existing staff directory page functions; review separately';
 END IF;
END $phase$;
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
CREATE FUNCTION arnite_private.staff_directory_page(role_filter text, sort_key text, search_term text, search_field text, page_offset integer, page_limit integer)
RETURNS TABLE(id uuid,email text,display_name text,role text,last_sign_in_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM arnite_private.staff_directory_ready();
  IF role_filter IS NULL OR role_filter NOT IN ('all','owner','co_owner','managing_director','admin','writer','moderator','commenter','viewer')
    OR sort_key IS NULL OR sort_key NOT IN ('newest','oldest','nameAsc','nameDesc','emailAsc')
    OR search_field IS NULL OR search_field NOT IN ('auto','email','name')
    OR search_term IS NULL OR length(search_term)>160
    OR page_offset IS NULL OR page_offset<0 OR page_offset>100000
    OR page_limit IS NULL OR page_limit<1 OR page_limit>200 THEN
     RAISE invalid_parameter_value;
  END IF;
  RETURN QUERY SELECT p.id,p.email,p.display_name,p.role,u.last_sign_in_at
    FROM public.arnite_profiles p LEFT JOIN auth.users u ON u.id=p.id
    WHERE (role_filter='all' OR p.role=role_filter)
      AND (search_term='' OR strpos(lower(CASE WHEN search_field='email' OR (search_field='auto' AND strpos(search_term,'@')>0)
          THEN coalesce(p.email,'') ELSE coalesce(p.display_name,'') END),lower(search_term))>0)
    ORDER BY CASE WHEN sort_key='newest' THEN u.last_sign_in_at END DESC NULLS LAST,
      CASE WHEN sort_key='oldest' THEN u.last_sign_in_at END ASC NULLS LAST,
      CASE WHEN sort_key='nameAsc' THEN p.display_name END ASC NULLS LAST,
      CASE WHEN sort_key='nameDesc' THEN p.display_name END DESC NULLS LAST,
      CASE WHEN sort_key='emailAsc' THEN p.email END ASC NULLS LAST,
      p.id ASC LIMIT page_limit OFFSET page_offset;
END $$;
REVOKE ALL ON FUNCTION arnite_private.staff_directory_page(text,text,text,text,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION arnite_private.staff_directory_page(text,text,text,text,integer,integer) TO authenticated;
CREATE FUNCTION public.arnite_staff_directory_page(role_filter text,sort_key text,search_term text,search_field text,page_offset integer,page_limit integer)
RETURNS TABLE(id uuid,email text,display_name text,role text,last_sign_in_at timestamptz)
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT * FROM arnite_private.staff_directory_page(role_filter,sort_key,search_term,search_field,page_offset,page_limit)
$$;
REVOKE ALL ON FUNCTION public.arnite_staff_directory_page(text,text,text,text,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.arnite_staff_directory_page(text,text,text,text,integer,integer) TO authenticated;
DO $phase$
DECLARE f record; p pg_catalog.pg_proc%ROWTYPE; sig text;
BEGIN
 IF NOT pg_catalog.has_schema_privilege('authenticated','arnite_private','USAGE') OR
    NOT pg_catalog.has_schema_privilege('authenticated','public','USAGE') THEN
   RAISE EXCEPTION 'Existing authenticated schema usage missing; do not widen it';
 END IF;
 FOR f IN SELECT * FROM (VALUES
    ('arnite_private.staff_directory_ready()',true),
    ('public.arnite_staff_directory_ready()',false),
    ('arnite_private.staff_directory_page(text,text,text,text,integer,integer)',true),
    ('public.arnite_staff_directory_page(text,text,text,text,integer,integer)',false)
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
COMMIT;
