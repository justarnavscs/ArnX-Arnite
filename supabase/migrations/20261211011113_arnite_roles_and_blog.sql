alter table public.arnite_profiles drop constraint arnite_profiles_role_check;
alter table public.arnite_profiles alter column role set default 'commenter';
update public.arnite_profiles set role = 'commenter' where role = 'user';
alter table public.arnite_profiles add constraint arnite_profiles_role_check
  check (role in ('owner', 'admin', 'moderator', 'commenter', 'viewer'));

create function arnite_private.protect_owner()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.role = 'owner' then
    if tg_op = 'DELETE' then
      raise exception 'The site owner cannot be deleted' using errcode = '42501';
    elsif new.role <> old.role or new.id <> old.id then
      raise exception 'The site owner cannot be changed' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function arnite_private.protect_owner() from public;

create trigger arnite_protect_owner
before delete or update of role, id on public.arnite_profiles
for each row execute function arnite_private.protect_owner();

create function arnite_private.my_role()
returns text language sql stable security definer set search_path = '' as $$
  select role from public.arnite_profiles where id = auth.uid();
$$;
revoke all on function arnite_private.my_role() from public;
grant execute on function arnite_private.my_role() to authenticated;

create function arnite_private.set_role(target uuid, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor_role text;
  target_role text;
begin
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
revoke all on function arnite_private.set_role(uuid, text) from public;
grant execute on function arnite_private.set_role(uuid, text) to authenticated;

create function public.arnite_set_role(target uuid, new_role text)
returns void language sql security invoker set search_path = '' as $$
  select arnite_private.set_role(target, new_role);
$$;
revoke all on function public.arnite_set_role(uuid, text) from public, anon, authenticated;
grant execute on function public.arnite_set_role(uuid, text) to authenticated;

create or replace function arnite_private.set_admin(target uuid, make_admin boolean)
returns void language sql security invoker set search_path = '' as $$
  select arnite_private.set_role(target, case when make_admin then 'admin' else 'commenter' end);
$$;

create table public.arnite_posts (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 160),
  summary text not null check (char_length(btrim(summary)) between 1 and 500),
  body_html text not null check (char_length(body_html) between 1 and 100000),
  cover_url text check (cover_url is null or (cover_url ~ '^https://' and char_length(cover_url) <= 2048)),
  cover_alt text not null default '' check (char_length(cover_alt) <= 200),
  published boolean not null default false,
  created_at timestamptz not null default now(),
  like_count integer not null default 0 check (like_count >= 0)
);

create table public.arnite_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.arnite_posts(id) on delete cascade,
  user_id uuid default auth.uid() references public.arnite_profiles(id) on delete set null,
  author_name text not null,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);

create table public.arnite_likes (
  post_id uuid not null references public.arnite_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.arnite_profiles(id) on delete cascade,
  primary key (post_id, user_id)
);

create index arnite_public_posts on public.arnite_posts (created_at desc) where published;
create index arnite_comments_post on public.arnite_comments (post_id, created_at);
create index arnite_comments_user on public.arnite_comments (user_id);
create index arnite_likes_user on public.arnite_likes (user_id);

alter table public.arnite_posts enable row level security;
alter table public.arnite_comments enable row level security;
alter table public.arnite_likes enable row level security;

revoke all on public.arnite_posts, public.arnite_comments, public.arnite_likes from anon, authenticated;
grant select on public.arnite_posts to anon, authenticated;
grant insert (title, summary, body_html, cover_url, cover_alt, published),
      update (title, summary, body_html, cover_url, cover_alt, published) on public.arnite_posts to authenticated;
grant select (id, post_id, author_name, body, created_at) on public.arnite_comments to anon, authenticated;
grant insert (post_id, body), delete on public.arnite_comments to authenticated;
grant select, delete, insert (post_id) on public.arnite_likes to authenticated;

create policy arnite_public_posts on public.arnite_posts for select to anon, authenticated using (published);
create policy arnite_staff_posts on public.arnite_posts for select to authenticated
  using ((select arnite_private.is_staff()));
create policy arnite_staff_insert_posts on public.arnite_posts for insert to authenticated
  with check ((select arnite_private.is_staff()));
create policy arnite_staff_update_posts on public.arnite_posts for update to authenticated
  using ((select arnite_private.is_staff())) with check ((select arnite_private.is_staff()));

create policy arnite_public_comments on public.arnite_comments for select to anon, authenticated using (
  exists (select 1 from public.arnite_posts where id = post_id and published)
);
create policy arnite_reader_comments on public.arnite_comments for insert to authenticated with check (
  user_id = (select auth.uid()) and (select arnite_private.my_role()) in ('owner','admin','moderator','commenter')
  and exists (select 1 from public.arnite_posts where id = post_id and published)
);
create policy arnite_moderate_comments on public.arnite_comments for delete to authenticated using (
  (select arnite_private.my_role()) in ('owner','admin','moderator')
);

create policy arnite_read_own_likes on public.arnite_likes for select to authenticated
  using (user_id = (select auth.uid()));
create policy arnite_add_own_likes on public.arnite_likes for insert to authenticated with check (
  user_id = (select auth.uid()) and (select arnite_private.my_role()) in ('owner','admin','moderator','commenter')
  and exists (select 1 from public.arnite_posts where id = post_id and published)
);
create policy arnite_remove_own_likes on public.arnite_likes for delete to authenticated
  using (user_id = (select auth.uid()));

create function arnite_private.name_comment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  select display_name into new.author_name from public.arnite_profiles where id = new.user_id;
  return new;
end;
$$;
revoke all on function arnite_private.name_comment() from public;
create trigger arnite_name_comment before insert on public.arnite_comments
for each row execute function arnite_private.name_comment();

create function arnite_private.count_like()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    update public.arnite_posts set like_count = like_count + 1 where id = new.post_id;
  else
    update public.arnite_posts set like_count = like_count - 1 where id = old.post_id;
  end if;
  return null;
end;
$$;
revoke all on function arnite_private.count_like() from public;
create trigger arnite_count_like after insert or delete on public.arnite_likes
for each row execute function arnite_private.count_like();
