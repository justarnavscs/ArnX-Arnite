-- Apply before the Writer UI. Existing UI explicitly selects public post fields.
alter table public.arnite_profiles drop constraint arnite_profiles_role_check;
alter table public.arnite_profiles add constraint arnite_profiles_role_check
  check (role in ('owner', 'admin', 'writer', 'moderator', 'commenter', 'viewer'));

-- Both public setter endpoints already delegate here. Keep their signatures so
-- cached clients retain legacy controls, but only the owner can change Writer.
create or replace function arnite_private.set_role(target uuid, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  target_role text;
begin
  if actor is null or actor = target or not arnite_private.account_policy_allows_access() then
    raise exception 'Only the site owner can change another account role' using errcode = '42501';
  end if;
  select role into actor_role from public.arnite_profiles where id = actor for share;
  if actor_role is null or actor_role not in ('owner','admin') then
    raise exception 'You cannot assign this role' using errcode = '42501';
  end if;
  if new_role is null or new_role not in ('admin', 'writer', 'moderator', 'commenter', 'viewer') then
    raise exception 'Invalid role' using errcode = '22023';
  end if;
  select role into target_role from public.arnite_profiles where id = target for update;
  if target_role is null or target_role = 'owner' or (actor_role = 'admin' and target_role = 'admin') then
    raise exception 'You cannot change this account' using errcode = '42501';
  end if;
  if actor_role <> 'owner' and (target_role = 'writer' or new_role = 'writer') then
    raise exception 'Only the site owner can change the Writer role' using errcode = '42501';
  end if;
  if target_role is distinct from new_role then
    update public.arnite_profiles set role = new_role where id = target;
  end if;
end;
$$;

alter table public.arnite_posts
  add column draft_writer_id uuid references public.arnite_profiles(id) on delete set null,
  add constraint arnite_posts_writer_draft_only check (draft_writer_id is null or not published);
create index arnite_posts_writer_drafts on public.arnite_posts (draft_writer_id, created_at desc)
  where draft_writer_id is not null;

-- The writer's account identifier is authorization data, not an article field.
-- Existing INSERT/UPDATE grants already exclude this new column.
revoke select on public.arnite_posts from public, anon, authenticated;
grant select (id, title, summary, body_html, cover_url, cover_alt, published, created_at, like_count)
  on public.arnite_posts to anon, authenticated;

create function arnite_private.bind_post_writer()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if current_user = 'authenticated' then
      if arnite_private.my_role() = 'writer' then
        new.draft_writer_id := auth.uid();
      end if;
    end if;
  else
    if current_user = 'authenticated' then
      if arnite_private.my_role() = 'writer'
         and (new.cover_url is distinct from old.cover_url or new.cover_alt is distinct from old.cover_alt) then
        raise exception 'Only editorial staff can set a cover image' using errcode = '42501';
      end if;
    end if;
    if new.published and not old.published then
      -- Publication hands the article to editorial staff permanently. Archiving a
      -- previously published article does not restore writer access.
      new.draft_writer_id := null;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function arnite_private.bind_post_writer() from public, anon, authenticated;

create trigger arnite_bind_post_writer before insert on public.arnite_posts
for each row execute function arnite_private.bind_post_writer();
create trigger arnite_maintain_post_writer before update of published, cover_url, cover_alt on public.arnite_posts
for each row execute function arnite_private.bind_post_writer();

-- The existing restrictive Account Policy guards still apply to all three policies.
create policy arnite_writer_read_own_drafts on public.arnite_posts for select to authenticated
  using (not published and draft_writer_id = (select auth.uid()) and (select arnite_private.my_role()) = 'writer');
create policy arnite_writer_insert_own_draft on public.arnite_posts for insert to authenticated
  with check (
    not published and cover_url is null and cover_alt = ''
    and draft_writer_id = (select auth.uid()) and (select arnite_private.my_role()) = 'writer'
  );
create policy arnite_writer_update_own_draft on public.arnite_posts for update to authenticated
  using (not published and draft_writer_id = (select auth.uid()) and (select arnite_private.my_role()) = 'writer')
  with check (not published and draft_writer_id = (select auth.uid()) and (select arnite_private.my_role()) = 'writer');

-- Preserve existing public-comment moderation; do not give Moderators a path to
-- remove comments attached to a private (for example, archived) article.
alter policy arnite_moderate_comments on public.arnite_comments using (
  (select arnite_private.my_role()) in ('owner', 'admin')
  or (
    (select arnite_private.my_role()) = 'moderator'
    and exists (select 1 from public.arnite_posts where id = post_id and published)
  )
);
