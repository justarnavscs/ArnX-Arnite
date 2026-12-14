-- Compatibility first: apply before shipping the consent UI.
-- Enable the enforcement flag only after verifying the deployed frontend.
create table arnite_private.account_policy_config (
  singleton boolean primary key default true check (singleton),
  current_version text not null check (current_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  enforce_account_access boolean not null default false
);
alter table arnite_private.account_policy_config enable row level security;
revoke all on arnite_private.account_policy_config from public, anon, authenticated;
insert into arnite_private.account_policy_config (current_version) values ('2026-12-14');

create table public.arnite_account_acknowledgments (
  user_id uuid not null references public.arnite_profiles(id) on delete cascade,
  policy_version text not null check (policy_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  accepted_at timestamptz not null default now(),
  primary key (user_id, policy_version)
);
alter table public.arnite_account_acknowledgments enable row level security;
revoke all on public.arnite_account_acknowledgments from public, anon, authenticated;
grant select on public.arnite_account_acknowledgments to authenticated;
grant insert (user_id, policy_version) on public.arnite_account_acknowledgments to authenticated;

create function arnite_private.is_current_account_policy(version text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from arnite_private.account_policy_config where current_version = version
  );
$$;
revoke all on function arnite_private.is_current_account_policy(text) from public, anon, authenticated;
grant execute on function arnite_private.is_current_account_policy(text) to authenticated;

create policy arnite_read_my_acknowledgments on public.arnite_account_acknowledgments
for select to authenticated using (user_id = (select auth.uid()));

create policy arnite_record_my_acknowledgment on public.arnite_account_acknowledgments
for insert to authenticated with check (
  user_id = (select auth.uid()) and (select arnite_private.is_current_account_policy(policy_version))
);

create function arnite_private.account_policy_allows_access()
returns boolean language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) is not null and exists (
    select 1 from arnite_private.account_policy_config c
    where not c.enforce_account_access or exists (
      select 1 from public.arnite_account_acknowledgments a
      where a.user_id = (select auth.uid()) and a.policy_version = c.current_version
    )
  );
$$;
revoke all on function arnite_private.account_policy_allows_access() from public, anon, authenticated;
grant execute on function arnite_private.account_policy_allows_access() to authenticated;

-- The profile's own read and blog's/website's public reads stay available.
create policy arnite_account_terms_profile_directory on public.arnite_profiles
as restrictive for select to authenticated using (
  id = (select auth.uid()) or (select arnite_private.account_policy_allows_access())
);
create policy arnite_account_terms_profile_write on public.arnite_profiles
as restrictive for update to authenticated using (
  (select arnite_private.account_policy_allows_access())
) with check ((select arnite_private.account_policy_allows_access()));

create policy arnite_account_terms_blog_drafts on public.arnite_posts
as restrictive for select to authenticated using (
  published or (select arnite_private.account_policy_allows_access())
);
create policy arnite_account_terms_blog_insert on public.arnite_posts
as restrictive for insert to authenticated with check ((select arnite_private.account_policy_allows_access()));
create policy arnite_account_terms_blog_update on public.arnite_posts
as restrictive for update to authenticated using (
  (select arnite_private.account_policy_allows_access())
) with check ((select arnite_private.account_policy_allows_access()));

create policy arnite_account_terms_comment_insert on public.arnite_comments
as restrictive for insert to authenticated with check ((select arnite_private.account_policy_allows_access()));
create policy arnite_account_terms_comment_delete on public.arnite_comments
as restrictive for delete to authenticated using ((select arnite_private.account_policy_allows_access()));
create policy arnite_account_terms_likes on public.arnite_likes
as restrictive for all to authenticated using (
  (select arnite_private.account_policy_allows_access())
) with check ((select arnite_private.account_policy_allows_access()));

create policy arnite_account_terms_site_drafts on public.arnite_site_versions
as restrictive for select to authenticated using (
  stage = 'published' or (select arnite_private.account_policy_allows_access())
);
create policy arnite_account_terms_site_write on public.arnite_site_versions
as restrictive for update to authenticated using (
  (select arnite_private.account_policy_allows_access())
) with check ((select arnite_private.account_policy_allows_access()));

-- The legacy admin RPC delegates to this same private role setter.
create or replace function arnite_private.set_role(target uuid, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor_role text;
  target_role text;
begin
  if not arnite_private.account_policy_allows_access() then
    raise exception 'Review the account policies before using this feature' using errcode = '42501';
  end if;
  if new_role is null or new_role not in ('admin', 'moderator', 'commenter', 'viewer') then
    raise exception 'Invalid role' using errcode = '22023';
  end if;
  select role into actor_role from public.arnite_profiles where id = auth.uid() for share;
  if actor_role is null or actor_role not in ('owner', 'admin') or target = auth.uid() then
    raise exception 'You cannot assign this role' using errcode = '42501';
  end if;
  select role into target_role from public.arnite_profiles where id = target for update;
  if target_role is null or target_role = 'owner' or (actor_role = 'admin' and target_role = 'admin') then
    raise exception 'You cannot change this account' using errcode = '42501';
  end if;
  update public.arnite_profiles set role = new_role where id = target;
end;
$$;
