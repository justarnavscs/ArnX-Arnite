-- Dormant review proposal: Owner sign-in assurance. Never enable without full
-- privileged RPC/API coverage, two verified independent factors, and hosted recovery rehearsal.
begin;
create table arnite_private.owner_entry_config(singleton boolean primary key default true check(singleton), enabled boolean not null default false);
alter table arnite_private.owner_entry_config enable row level security;
revoke all on arnite_private.owner_entry_config from public,anon,authenticated,service_role;
insert into arnite_private.owner_entry_config(singleton,enabled) values(true,false);
create function arnite_private.owner_entry_status()
returns text language sql stable security definer set search_path='' as $$
 select case
 when auth.uid() is null then 'challenge'
 when not exists(select 1 from arnite_private.coowner_config c where c.singleton and c.creator=auth.uid()) then 'not-required'
 when not exists(select 1 from arnite_private.owner_entry_config c where c.singleton and c.enabled) then 'disabled'
 when exists(select 1 from public.arnite_profiles p where p.id=auth.uid() and p.role='owner')
   and arnite_private.coowner_live_proof(auth.uid(),false) then 'verified'
 else 'challenge' end
$$;
revoke all on function arnite_private.owner_entry_status() from public,anon,authenticated,service_role;
grant execute on function arnite_private.owner_entry_status() to authenticated;
create function public.arnite_owner_entry_status()
returns text language sql stable security invoker set search_path='' as $$ select arnite_private.owner_entry_status() $$;
revoke all on function public.arnite_owner_entry_status() from public,anon,authenticated,service_role;
grant execute on function public.arnite_owner_entry_status() to authenticated;
-- Restrictive, not a new permissive grant: protect direct profile-directory reads;
-- retain owner's own bootstrap profile so Auth can render challenge.
create policy arnite_owner_entry_directory on public.arnite_profiles as restrictive for select to authenticated
using (id=(select auth.uid()) or (select arnite_private.owner_entry_status()) <> 'challenge');
-- Existing helper retains non-owner staff behavior; for owner requires native
-- proof once enabled. Other sensitive paths still require individual audit.
create or replace function arnite_private.is_staff()
returns boolean language sql stable security definer set search_path='' as $$
 select exists (select 1 from public.arnite_profiles where id=auth.uid() and role in ('owner','admin'))
 and arnite_private.owner_entry_status() <> 'challenge'
$$;
commit;
