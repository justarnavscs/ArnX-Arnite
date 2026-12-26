-- Draft / not installed. The profile relation currently contains only five displayed fields.
-- Preserve all existing restrictive account-policy and canary policies.
BEGIN;
-- Do not expand table SELECT policies. MD access is through an exact projection only.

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
COMMIT;
