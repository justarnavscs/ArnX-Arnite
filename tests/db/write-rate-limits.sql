\set ON_ERROR_STOP on
-- Run from the repository root against a NEW disposable PostgreSQL database,
-- with no app schema or user data. The fixture uses transaction rollback.
begin;
do $$
begin
  if exists (select from pg_namespace where nspname in ('auth', 'arnite_private'))
     or to_regclass('public.arnite_posts') is not null then
    raise exception 'Refusing to run in an existing application database';
  end if;
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end;
$$;
create schema auth;
create schema arnite_private;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('test.actor',true),'')::uuid
$$;
create table public.arnite_profiles (
  id uuid primary key references auth.users on delete cascade,
  role text not null,
  display_name text not null default 'fixture'
);
create table public.arnite_posts (
  id integer generated always as identity primary key,
  title text not null,
  summary text,
  body_html text,
  cover_url text,
  cover_alt text,
  published boolean,
  like_count integer not null default 0
);
create table public.arnite_likes (
  post_id integer references public.arnite_posts on delete cascade,
  user_id uuid not null references public.arnite_profiles on delete cascade,
  primary key(post_id, user_id)
);
create table public.arnite_comments (
  id integer primary key,
  post_id integer references public.arnite_posts on delete cascade
);
\ir ../../supabase/migrations/20261211035237_arnite_write_rate_limits.sql
\ir ../../supabase/migrations/20261221100000_arnite_write_limit_coverage.sql

do $$
declare
  owner uuid := '00000000-0000-4000-8000-000000000001';
  editor uuid := '00000000-0000-4000-8000-000000000002';
  reader uuid := '00000000-0000-4000-8000-000000000003';
begin
  insert into auth.users values (owner), (editor), (reader);
  insert into public.arnite_profiles(id, role) values (owner,'owner'),(editor,'admin'),(reader,'commenter');
  insert into public.arnite_posts(title) select 'Seed ' || n from generate_series(1,70) n;
  insert into public.arnite_likes(post_id,user_id) select id,reader from public.arnite_posts;
  insert into public.arnite_comments(id,post_id) select n,70 from generate_series(1,70) n;

  perform set_config('test.actor',editor::text,true);
  for i in 1..10 loop
    insert into public.arnite_posts(title) values ('Editor article ' || i);
    update public.arnite_posts set body_html = 'Editor body ' || i where id=1;
  end loop;
  begin
    update public.arnite_posts set published=true where id=1;
    raise exception 'Expected editor write cap';
  exception when sqlstate 'PT429' then null;
  end;
  update public.arnite_posts set like_count=like_count+1 where id=1;
  if (select like_count from public.arnite_posts where id=1) <> 1 then
    raise exception 'Like-count maintenance exhausted editor allowance';
  end if;
  update arnite_private.write_limits set window_start=statement_timestamp()-interval '61 seconds'
    where user_id=editor and action='blog_edit';
  update public.arnite_posts set published=true where id=1;
  if (select request_count from arnite_private.write_limits where user_id=editor and action='blog_edit') <> 1 then
    raise exception 'Window rollover did not reset editor count';
  end if;

  for i in 1..10 loop
    update public.arnite_profiles set display_name='Editor ' || i where id=editor;
  end loop;
  begin
    update public.arnite_profiles set display_name='Blocked' where id=editor;
    raise exception 'Expected existing profile write cap';
  exception when sqlstate 'PT429' then null;
  end;

  perform set_config('test.actor',owner::text,true);
  for i in 1..25 loop
    update public.arnite_posts set body_html='Owner body ' || i where id=1;
    update public.arnite_profiles set display_name='Owner ' || i where id=owner;
  end loop;
  if exists (select from arnite_private.write_limits where user_id=owner and action in ('profile','blog_edit')) then
    raise exception 'Ordinary owner edits hit a user counter';
  end if;
  for i in 1..12 loop
    update public.arnite_profiles set role=case when i%2=0 then 'commenter' else 'viewer' end where id=reader;
  end loop;
  begin
    update public.arnite_profiles set role='viewer' where id=reader;
    raise exception 'Owner sensitive role change no longer capped';
  exception when sqlstate 'PT429' then null;
  end;
  delete from public.arnite_comments where id <= 30;
  begin
    delete from public.arnite_comments where id = 31;
    raise exception 'Owner moderation delete no longer capped';
  exception when sqlstate 'PT429' then null;
  end;
  if not exists (select from public.arnite_comments where id=31) then
    raise exception 'Over-limit direct delete must not remove the row';
  end if;
  delete from public.arnite_posts where id=70;
  if exists (select from public.arnite_comments where post_id=70) then
    raise exception 'Maintenance cascade did not complete';
  end if;

  perform set_config('test.actor',reader::text,true);
  delete from public.arnite_likes where post_id<=30 and user_id=reader;
  begin
    delete from public.arnite_likes where post_id=31 and user_id=reader;
    raise exception 'Expected regular like-removal cap';
  exception when sqlstate 'PT429' then null;
  end;
  -- Simulates FK cleanup, not a deployed user deletion endpoint.
  delete from auth.users where id=reader;
  if exists (select from public.arnite_likes where user_id=reader) then
    raise exception 'Account cascade did not complete';
  end if;
  perform set_config('test.actor','',true);
  insert into public.arnite_posts(title) values ('Backend maintenance');
end;
$$;

rollback;
