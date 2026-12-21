-- Application-level mutation quotas, in addition to edge and Auth provider limits.
-- Keep counters and window semantics from the existing migration.
create or replace function arnite_private.limit_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  action_key text := tg_argv[0];
  max_requests integer := tg_argv[1]::integer;
  attempted_at timestamptz := statement_timestamp();
begin
  -- Backend maintenance does not have a browser actor. Do not block cascading
  -- cleanup (e.g. likes deleted when an account is removed) on a user quota.
  if actor is null or (tg_op = 'DELETE' and pg_trigger_depth() > 1) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  -- This exemption applies only to ordinary editorial/profile writes. It is
  -- based on the current database role, not a supplied header or JWT metadata.
  -- The same owner still has community and role-change limits.
  if action_key in ('profile', 'blog_edit') then
    if exists (select 1 from public.arnite_profiles where id = actor and role = 'owner') then
      return new;
    end if;
  end if;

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
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function arnite_private.limit_write() from public, anon, authenticated;

create trigger arnite_rate_limit_like_removal before delete on public.arnite_likes
for each row execute function arnite_private.limit_write('like_removal', '30');

create trigger arnite_rate_limit_comment_removal before delete on public.arnite_comments
for each row execute function arnite_private.limit_write('comment_removal', '30');

-- Count editor-originated writes, never like-count maintenance.
create trigger arnite_rate_limit_blog_insert before insert on public.arnite_posts
for each row execute function arnite_private.limit_write('blog_edit', '20');

create trigger arnite_rate_limit_blog_update
before update of title, summary, body_html, cover_url, cover_alt, published on public.arnite_posts
for each row execute function arnite_private.limit_write('blog_edit', '20');
