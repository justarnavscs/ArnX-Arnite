-- Proposal only. Never install automatically; no LOGIN or password is created.
-- Apply to an isolated database first; verify hosted pooler and grants separately.
begin;
create role arnite_avatar_worker nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema public to arnite_avatar_worker;
revoke all on function public.arnite_avatar_operation(uuid,uuid,text,uuid),
 public.arnite_avatar_cleanup(text,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.arnite_avatar_operation(uuid,uuid,text,uuid),
 public.arnite_avatar_cleanup(text,uuid,uuid) to arnite_avatar_worker;
-- Deny accidental inherited/default privileges. Do not change unrelated ACLs to make this pass.
do $review$
begin
 if exists (select 1 from pg_auth_members m join pg_roles r on m.member=r.oid
   where r.rolname='arnite_avatar_worker') then raise exception 'Worker role membership unexpected'; end if;
 if exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname not in ('pg_catalog','information_schema')
   and n.nspname not like 'pg_%' and c.relkind in ('r','p','v','m','f')
   and has_schema_privilege('arnite_avatar_worker',n.oid,'USAGE')
   and (has_table_privilege('arnite_avatar_worker',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege('arnite_avatar_worker',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 then raise exception 'Worker has unrelated table privileges'; end if;
 if exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_%'
   and p.prosecdef and has_schema_privilege('arnite_avatar_worker',n.oid,'USAGE')
   and has_function_privilege('arnite_avatar_worker',p.oid,'EXECUTE')
   and p.oid not in ('public.arnite_avatar_operation(uuid,uuid,text,uuid)'::regprocedure,
   'public.arnite_avatar_cleanup(text,uuid,uuid)'::regprocedure))
 then raise exception 'Worker has unrelated privileged function'; end if;
 if exists (select 1 from pg_namespace n where n.nspname not in ('pg_catalog','information_schema')
   and n.nspname not like 'pg_%' and has_schema_privilege('arnite_avatar_worker',n.oid,'CREATE'))
 then raise exception 'Worker can create objects in a persistent schema'; end if;
end $review$;
commit;
