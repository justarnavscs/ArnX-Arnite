create table arnite_private.write_limits (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  window_start timestamptz not null,
  request_count integer not null check (request_count > 0),
  primary key (user_id, action)
);

alter table arnite_private.write_limits enable row level security;
revoke all on arnite_private.write_limits from public, anon, authenticated;

create function arnite_private.limit_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  action_key text := tg_argv[0];
  max_requests integer := tg_argv[1]::integer;
  attempted_at timestamptz := statement_timestamp();
begin
  if actor is null then return new; end if;

  insert into arnite_private.write_limits as existing
    (user_id, action, window_start, request_count)
  values (actor, action_key, attempted_at, 1)
  on conflict (user_id, action) do update
  set request_count = case when existing.window_start <= attempted_at - interval '1 minute'
      then 1 else existing.request_count + 1 end,
      window_start = case when existing.window_start <= attempted_at - interval '1 minute'
      then attempted_at else existing.window_start end
  where existing.window_start <= attempted_at - interval '1 minute'
     or existing.request_count < max_requests;

  if not found then
    raise sqlstate 'PT429' using message = 'Too many changes. Wait a minute and try again.';
  end if;
  return new;
end;
$$;

revoke all on function arnite_private.limit_write() from public, anon, authenticated;

create trigger arnite_rate_limit_comment before insert on public.arnite_comments
for each row execute function arnite_private.limit_write('comment', '6');
create trigger arnite_rate_limit_like before insert on public.arnite_likes
for each row execute function arnite_private.limit_write('like', '30');
create trigger arnite_rate_limit_profile before update of display_name on public.arnite_profiles
for each row when (old.display_name is distinct from new.display_name)
execute function arnite_private.limit_write('profile', '10');
create trigger arnite_rate_limit_roles before update of role on public.arnite_profiles
for each row when (old.role is distinct from new.role)
execute function arnite_private.limit_write('role', '12');
