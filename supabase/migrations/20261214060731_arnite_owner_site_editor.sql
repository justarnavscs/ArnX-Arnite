-- Site content is separate from account data and the existing blog.
create table public.arnite_site_versions (
  stage text primary key check (stage in ('draft', 'published')),
  revision integer not null default 0 check (revision >= 0),
  content jsonb not null default '{}' check (
    jsonb_typeof(content) = 'object' and octet_length(content::text) <= 65536
  )
);

insert into public.arnite_site_versions (stage) values ('draft'), ('published');

alter table public.arnite_site_versions enable row level security;
revoke all on public.arnite_site_versions from public, anon, authenticated;
grant select on public.arnite_site_versions to anon, authenticated;
grant update (content) on public.arnite_site_versions to authenticated;

create policy arnite_read_live_site on public.arnite_site_versions for select
to anon, authenticated using (stage = 'published');

create policy arnite_owner_read_site on public.arnite_site_versions for select
to authenticated using ((select arnite_private.my_role()) = 'owner');

create policy arnite_owner_write_site on public.arnite_site_versions for update
to authenticated using ((select arnite_private.my_role()) = 'owner')
with check ((select arnite_private.my_role()) = 'owner');

create function arnite_private.validate_site_content()
returns trigger language plpgsql set search_path = '' as $$
begin
  if jsonb_typeof(new.content) <> 'object' or octet_length(new.content::text) > 65536 then
    raise exception 'Invalid homepage content' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_each(new.content) as item(key, value)
    where key !~ '^[a-z0-9][-a-z0-9]{0,63}$'
       or jsonb_typeof(value) <> 'string'
       or char_length(value #>> '{}') not between 1 and 2048
       or (value #>> '{}') ~ '[[:cntrl:]]'
    limit 1
  ) then
    raise exception 'Invalid homepage field' using errcode = '22023';
  end if;
  new.revision := old.revision + 1;
  return new;
end;
$$;
revoke all on function arnite_private.validate_site_content() from public, anon, authenticated;

create trigger arnite_validate_site_content before update of content on public.arnite_site_versions
for each row execute function arnite_private.validate_site_content();

-- This runs with the caller's permissions and row policies.
-- Lock the reviewed draft while copying it and compare both loaded revisions.
create function public.arnite_publish_site_draft(expected_draft integer, expected_live integer)
returns setof public.arnite_site_versions
language plpgsql security invoker set search_path = '' as $$
declare
  snapshot jsonb;
begin
  if (select arnite_private.my_role()) is distinct from 'owner' then
    raise exception 'Only the site owner can publish' using errcode = '42501';
  end if;
  select content into snapshot from public.arnite_site_versions
  where stage = 'draft' and revision = expected_draft for share;

  if not found then
    raise sqlstate 'PT409' using message = 'The draft changed';
  end if;

  return query
    update public.arnite_site_versions
    set content = snapshot
    where stage = 'published' and revision = expected_live
    returning *;

  if not found then
    raise sqlstate 'PT409' using message = 'The published page changed';
  end if;
end;
$$;
revoke all on function public.arnite_publish_site_draft(integer, integer) from public, anon, authenticated;
grant execute on function public.arnite_publish_site_draft(integer, integer) to authenticated;
