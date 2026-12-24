-- Private MD proposal; prerequisite: reviewed Co-owner phases 1–3. Not a production migration.
-- Phase 1: additive, disabled MD metadata and helpers; reuse established live session proof.
create table arnite_private.managing_director_config(singleton boolean primary key default true check(singleton),
  creator uuid not null, enabled boolean not null default false);
insert into arnite_private.managing_director_config(singleton,creator)
select true,c.creator from arnite_private.coowner_config c join public.arnite_profiles p on p.id=c.creator where c.singleton and p.role='owner';
-- Fail migration if there is no original Owner to pin.
do $$ begin if not exists(select 1 from arnite_private.managing_director_config) then raise exception 'Original owner required'; end if; end $$;
create table arnite_private.managing_director_role_audit (
  event_id bigint generated always as identity primary key,
  actor uuid not null,target uuid not null,old_role text not null,new_role text not null,
  at timestamptz not null default statement_timestamp(),check(old_role<>new_role)
);
alter table arnite_private.managing_director_config enable row level security;
alter table arnite_private.managing_director_role_audit enable row level security;
revoke all on arnite_private.managing_director_config,arnite_private.managing_director_role_audit from public,anon,authenticated,service_role;
create function arnite_private.managing_director_audit_immutable() returns trigger language plpgsql set search_path='' as $$
begin raise insufficient_privilege using message='Audit is append-only'; end $$;
revoke all on function arnite_private.managing_director_audit_immutable() from public,anon,authenticated,service_role;
create trigger arnite_managing_director_audit_immutable before update or delete or truncate on arnite_private.managing_director_role_audit
for each statement execute function arnite_private.managing_director_audit_immutable();

create function arnite_private.managing_director_access() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from arnite_private.managing_director_config c,public.arnite_profiles p
   where c.singleton and c.enabled and p.id=auth.uid() and p.role='managing_director')
   and arnite_private.account_policy_allows_access() and arnite_private.coowner_live_proof(auth.uid(),false)
$$;
revoke all on function arnite_private.managing_director_access() from public,anon,authenticated,service_role;
grant execute on function arnite_private.managing_director_access() to authenticated;

-- Phase 2: additive, guarded role and operation-specific RLS. Never change is_staff or the ordinary-role setter.
alter table public.arnite_profiles drop constraint arnite_profiles_role_check;
alter table public.arnite_profiles add constraint arnite_profiles_role_check
  check(role in ('owner','co_owner','managing_director','admin','writer','moderator','commenter','viewer'));

create function arnite_private.guard_managing_director_transition() returns trigger
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); pinned uuid; enabled boolean;
begin
 if tg_op='INSERT' then
   if new.role='managing_director' then raise insufficient_privilege; end if; return new;
 elsif tg_op='DELETE' then
   if old.role='managing_director' then raise insufficient_privilege using message='Revoke Managing Director first'; end if; return old;
 end if;
 if old.role<>'managing_director' and new.role<>'managing_director' then return new; end if;
 if old.id is distinct from new.id then raise insufficient_privilege; end if;
 if old.role=new.role then return new; end if;
 select c.creator,c.enabled into pinned,enabled from arnite_private.managing_director_config c where singleton for share;
 if actor is null or actor is distinct from pinned or actor=old.id or
   not exists(select 1 from public.arnite_profiles p where p.id=actor and p.role='owner') or
   not arnite_private.account_policy_allows_access() then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(actor);
 if new.role='managing_director' then
   if not coalesce(enabled,false) or old.role<>'admin' or 2 > (select count(*) from (
     select f.id from auth.users u join auth.mfa_factors f on f.user_id=u.id where u.id=old.id
     and u.deleted_at is null and u.is_anonymous is false and u.email=old.email and u.email=new.email
     and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=statement_timestamp())
     and f.status::text='verified' and f.factor_type::text='totp' for share of u,f) eligible_factors) then
     raise insufficient_privilege using message='Only confirmed non-banned Admin with two verified authenticators is eligible'; end if;
 elsif old.role='managing_director' and new.role<>'admin' then raise insufficient_privilege; end if;
 insert into arnite_private.managing_director_role_audit(actor,target,old_role,new_role) values(actor,old.id,old.role,new.role);
 return new;
end $$;
revoke all on function arnite_private.guard_managing_director_transition() from public,anon,authenticated,service_role;
create trigger arnite_guard_managing_director_transition before insert or update of role,id or delete on public.arnite_profiles
for each row execute function arnite_private.guard_managing_director_transition();

create function arnite_private.set_managing_director(target uuid, expected_role text, promote boolean) returns void
language plpgsql security definer set search_path='' as $$
declare existing_role text; actor uuid:=auth.uid();
begin
 if actor is null or actor=target or not exists(select 1 from arnite_private.managing_director_config c join public.arnite_profiles p on p.id=c.creator where c.creator=actor and p.role='owner')
  or not arnite_private.account_policy_allows_access() then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(actor);
 if promote is null or expected_role is distinct from (case when promote then 'admin' else 'managing_director' end) then raise invalid_parameter_value; end if;
 -- Trigger pins immutable creator, fresh proof, eligibility and audit.
 select role into existing_role from public.arnite_profiles where id=target for update;
 if existing_role is distinct from expected_role then raise sqlstate 'PT409' using message='Role changed; refresh and review'; end if;
 update public.arnite_profiles set role=case when promote then 'managing_director' else 'admin' end where id=target;
end $$;
revoke all on function arnite_private.set_managing_director(uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function arnite_private.set_managing_director(uuid,text,boolean) to authenticated;
create function public.arnite_set_managing_director(target uuid,expected_role text,promote boolean) returns void
language sql security invoker set search_path='' as $$ select arnite_private.set_managing_director(target,expected_role,promote) $$;
revoke all on function public.arnite_set_managing_director(uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.arnite_set_managing_director(uuid,text,boolean) to authenticated;

-- Do NOT broaden is_staff(): other owner-only and native moderation RPCs stay unchanged.
create policy arnite_managing_director_blog_read on public.arnite_posts for select to authenticated using ((select arnite_private.managing_director_access()));
create policy arnite_managing_director_blog_insert on public.arnite_posts for insert to authenticated with check ((select arnite_private.managing_director_access()));
create policy arnite_managing_director_blog_update on public.arnite_posts for update to authenticated using ((select arnite_private.managing_director_access())) with check ((select arnite_private.managing_director_access()));
create policy arnite_managing_director_comment_moderation on public.arnite_comments for delete to authenticated using ((select arnite_private.managing_director_access()));
create policy arnite_managing_director_site_draft_read on public.arnite_site_versions for select to authenticated using (stage='draft' and (select arnite_private.managing_director_access()));
create policy arnite_managing_director_site_draft_edit on public.arnite_site_versions for update to authenticated using (stage='draft' and (select arnite_private.managing_director_access())) with check (stage='draft' and (select arnite_private.managing_director_access()));
