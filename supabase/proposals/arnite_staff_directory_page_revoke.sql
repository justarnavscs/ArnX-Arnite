-- REVIEW ONLY. Separately approve rollback after turning off the UI flag.
-- Revoke only phase-2 page access; preserve existing readiness and all other rights.
BEGIN;
REVOKE EXECUTE ON FUNCTION public.arnite_staff_directory_page(text,text,text,text,integer,integer)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE EXECUTE ON FUNCTION arnite_private.staff_directory_page(text,text,text,text,integer,integer)
  FROM PUBLIC,anon,authenticated,service_role;
DO $phase$
DECLARE sig text; r text;
BEGIN
 FOREACH sig IN ARRAY ARRAY['public.arnite_staff_directory_page(text,text,text,text,integer,integer)','arnite_private.staff_directory_page(text,text,text,text,integer,integer)'] LOOP
   FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
     IF pg_catalog.has_function_privilege(r,sig,'EXECUTE') THEN RAISE EXCEPTION 'Page revoke incomplete'; END IF;
   END LOOP;
 END LOOP;
END $phase$;
COMMIT;
