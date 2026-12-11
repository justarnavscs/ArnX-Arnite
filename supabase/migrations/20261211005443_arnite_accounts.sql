create schema if not exists arnite_private;
revoke all on schema arnite_private from public;
grant usage on schema arnite_private to authenticated;

create table public.arnite_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 60),
  created_at timestamptz not null default now(),
  role text not null default 'user' check (role in ('user', 'admin', 'owner'))
);
create unique index arnite_single_owner on public.arnite_profiles (role) where role = 'owner';
create index arnite_profiles_recent on public.arnite_profiles (created_at desc);

alter table public.arnite_profiles enable row level security;
revoke all on public.arnite_profiles from anon, authenticated;
grant select, update (display_name) on public.arnite_profiles to authenticated;

create function arnite_private.sync_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.email is not null and new.email_confirmed_at is not null then
    insert into public.arnite_profiles (id, email, display_name)
    values (
      new.id, new.email,
      coalesce(
        nullif(left(btrim(new.raw_user_meta_data ->> 'display_name'), 60), ''),
        nullif(left(btrim(split_part(new.email, '@', 1)), 60), ''),
        'Member'
      )
    )
    on conflict (id) do update set email = excluded.email;
  end if;
  return new;
end;
$$;
revoke all on function arnite_private.sync_profile() from public;

create trigger arnite_auth_profile
after insert or update of email, email_confirmed_at on auth.users
for each row execute function arnite_private.sync_profile();

create function arnite_private.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.arnite_profiles where id = auth.uid() and role in ('owner', 'admin')
  );
$$;
revoke all on function arnite_private.is_staff() from public;
grant execute on function arnite_private.is_staff() to authenticated;

create policy arnite_read_profiles on public.arnite_profiles
for select to authenticated
using (id = (select auth.uid()) or (select arnite_private.is_staff()));
create policy arnite_edit_own_name on public.arnite_profiles
for update to authenticated
using (id = (select auth.uid())) with check (id = (select auth.uid()));

create function arnite_private.set_admin(target uuid, make_admin boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.arnite_profiles where id = auth.uid() and role = 'owner'
  ) then
    raise exception 'Only the owner can manage admins' using errcode = '42501';
  end if;
  update public.arnite_profiles
  set role = case when make_admin then 'admin' else 'user' end
  where id = target and role <> 'owner';
  if not found then
    raise exception 'Member not found or is the owner' using errcode = '22023';
  end if;
end;
$$;
revoke all on function arnite_private.set_admin(uuid, boolean) from public;
grant execute on function arnite_private.set_admin(uuid, boolean) to authenticated;

create function public.arnite_set_admin(target uuid, make_admin boolean)
returns void language sql security invoker set search_path = '' as $$
  select arnite_private.set_admin(target, make_admin);
$$;
revoke all on function public.arnite_set_admin(uuid, boolean) from public, anon, authenticated;
grant execute on function public.arnite_set_admin(uuid, boolean) to authenticated;

insert into public.arnite_profiles (id, email, display_name)
select id, email, coalesce(
  nullif(left(btrim(raw_user_meta_data ->> 'display_name'), 60), ''),
  nullif(left(btrim(split_part(email, '@', 1)), 60), ''),
  'Member'
)
from auth.users where email is not null and email_confirmed_at is not null
on conflict (id) do nothing;
