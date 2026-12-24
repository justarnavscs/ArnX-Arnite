-- Proposal only. Depends on independently reviewed and enabled account-control
-- recent live TOTP helper. No migration or browser RPC is provided by this draft.
create table arnite_private.actor_edit_audit (
  event_id bigint generated always as identity primary key,
  actor uuid,
  recorded_at timestamptz not null default statement_timestamp(),
  kind text not null check(kind in ('post','role')),
  target uuid not null,
  operation text not null check(operation in ('INSERT','UPDATE','DELETE')),
  before_values jsonb,
  after_values jsonb
);
create index arnite_actor_audit_actor on arnite_private.actor_edit_audit(actor,event_id desc);
create index arnite_actor_audit_target on arnite_private.actor_edit_audit(kind,target,event_id desc);
create table arnite_private.actor_edit_compensations (
  original_event bigint primary key references arnite_private.actor_edit_audit(event_id),
  compensation_event bigint unique not null references arnite_private.actor_edit_audit(event_id),
  owner_actor uuid not null,
  recorded_at timestamptz not null default statement_timestamp(),
  check(original_event<>compensation_event)
);
alter table arnite_private.actor_edit_audit enable row level security;
alter table arnite_private.actor_edit_compensations enable row level security;
revoke all on arnite_private.actor_edit_audit, arnite_private.actor_edit_compensations from public, anon, authenticated, service_role;

create function arnite_private.deny_actor_audit_mutation() returns trigger
language plpgsql set search_path='' as $$
begin
  raise insufficient_privilege using message='Audit records are append-only';
end $$;
revoke all on function arnite_private.deny_actor_audit_mutation() from public, anon, authenticated, service_role;
create trigger arnite_actor_audit_append_only before update or delete or truncate on arnite_private.actor_edit_audit
for each statement execute function arnite_private.deny_actor_audit_mutation();
create trigger arnite_actor_receipt_append_only before update or delete or truncate on arnite_private.actor_edit_compensations
for each statement execute function arnite_private.deny_actor_audit_mutation();

create function arnite_private.actor_audit_projection(row_data jsonb, entity_kind text) returns jsonb
language sql immutable set search_path='' as $$
  select case when row_data is null then null
    when entity_kind='role' then jsonb_build_object('role',row_data->'role')
    else jsonb_build_object('title',row_data->'title','summary',row_data->'summary',
      'body_html',row_data->'body_html','cover_url',row_data->'cover_url',
      'cover_alt',row_data->'cover_alt','published',row_data->'published',
      'draft_writer_id',row_data->'draft_writer_id') end
$$;
revoke all on function arnite_private.actor_audit_projection(jsonb,text) from public, anon, authenticated, service_role;

create function arnite_private.capture_actor_edit() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  entity_kind text := case when tg_table_name='arnite_profiles' then 'role' else 'post' end;
  before_data jsonb;
  after_data jsonb;
  target_id uuid;
begin
  if tg_op<>'INSERT' then
    before_data:=arnite_private.actor_audit_projection(to_jsonb(old),entity_kind);
    target_id:=old.id;
  end if;
  if tg_op<>'DELETE' then
    after_data:=arnite_private.actor_audit_projection(to_jsonb(new),entity_kind);
    target_id:=new.id;
  end if;
  if before_data is distinct from after_data then
    insert into arnite_private.actor_edit_audit(actor,kind,target,operation,before_values,after_values)
      values(auth.uid(),entity_kind,target_id,tg_op,before_data,after_data);
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function arnite_private.capture_actor_edit() from public, anon, authenticated, service_role;
create trigger arnite_actor_post_audit after insert or update of title,summary,body_html,cover_url,cover_alt,published,draft_writer_id or delete
on public.arnite_posts for each row execute function arnite_private.capture_actor_edit();
create trigger arnite_actor_role_audit after insert or update of role or delete
on public.arnite_profiles for each row execute function arnite_private.capture_actor_edit();

create function arnite_private.require_actor_undo_owner() returns uuid
language plpgsql security definer set search_path='' as $$
declare caller uuid:=auth.uid();
begin
  if caller is null or not coalesce(arnite_private.account_policy_allows_access(),false)
    or not exists(select 1 from public.arnite_profiles where id=caller and role='owner') then
    raise insufficient_privilege;
  end if;
  -- Fail closed until the reviewed #80 helper is present AND the actual current
  -- session, AAL2 TOTP proof and verified factor pass its checks.
  perform arnite_private.require_recent_account_control_totp(caller);
  return caller;
end $$;
revoke all on function arnite_private.require_actor_undo_owner() from public, anon, authenticated, service_role;

create function arnite_private.actor_edit_reversible(e arnite_private.actor_edit_audit) returns boolean
language sql immutable set search_path='' as $$
  select case when e.kind='role' then e.operation='UPDATE'
      and e.before_values->>'role' in ('admin','writer','moderator','commenter','viewer')
      and e.after_values->>'role' in ('admin','writer','moderator','commenter','viewer')
    when e.kind='post' then e.operation='UPDATE'
      or (e.operation='INSERT' and e.after_values->>'published'='true')
    else false end
$$;
revoke all on function arnite_private.actor_edit_reversible(arnite_private.actor_edit_audit) from public, anon, authenticated, service_role;

-- Preview is read-only, bounded, and actor-specific, with exact event IDs. It
-- deliberately cannot return external email/push delivery or deleted data back.
create function arnite_private.preview_actor_undo(selected_actor uuid, before_id bigint default null)
returns table(event_id bigint, entity text,target uuid,recorded_at timestamptz,operation text,
  status text,before_values jsonb,after_values jsonb)
language plpgsql security definer set search_path='' as $$
declare caller uuid := arnite_private.require_actor_undo_owner();
begin
  if selected_actor is null or selected_actor=caller then raise insufficient_privilege; end if;
  return query select a.event_id,a.kind,a.target,a.recorded_at,a.operation,
    case when exists(select 1 from arnite_private.actor_edit_compensations c where c.original_event=a.event_id) then 'already_compensated'
      when not arnite_private.actor_edit_reversible(a) then 'not_reversible'
      when exists(select 1 from arnite_private.actor_edit_audit n where n.kind=a.kind and n.target=a.target and n.event_id>a.event_id) then 'newer_change_conflict'
      else 'eligible' end,a.before_values,a.after_values
  from arnite_private.actor_edit_audit a where a.actor=selected_actor
    and (before_id is null or a.event_id<before_id) order by a.event_id desc limit 50;
end $$;
revoke all on function arnite_private.preview_actor_undo(uuid,bigint) from public, anon, authenticated, service_role;

-- Exact IDs selected from dry-run. All-or-nothing on conflict; replay is a
-- receipt lookup, not a second write. Lock order is deterministic across batch.
create function arnite_private.apply_actor_undo(selected_actor uuid, selected_events bigint[])
returns table(original_event bigint, compensation_event bigint, outcome text)
language plpgsql security definer set search_path='' as $$
declare
  caller uuid:=arnite_private.require_actor_undo_owner();
  e arnite_private.actor_edit_audit;
  current_values jsonb;
  compensated bigint;
  old_role text;
  requested_count integer:=coalesce(cardinality(selected_events),0);
begin
  if selected_actor is null or selected_actor=caller then raise insufficient_privilege; end if;
  if requested_count<1 or requested_count>20 or requested_count<>(select count(distinct n) from unnest(selected_events) n)
      or requested_count<>(select count(*) from arnite_private.actor_edit_audit a where a.event_id=any(selected_events) and a.actor=selected_actor) then
    raise sqlstate 'PT422' using message='Select up to 20 unique events from this actor';
  end if;
  -- Serialize the undo operation with account-control operations. All normal
  -- post and profile mutations also hold their target row lock.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:account-control'));
  for e in select a.* from arnite_private.actor_edit_audit a
      where a.event_id=any(selected_events) and a.actor=selected_actor order by a.kind,a.target,a.event_id loop
    select c.compensation_event into compensated from arnite_private.actor_edit_compensations c where c.original_event=e.event_id;
    if found then
      return query select e.event_id,compensated,'already_compensated'::text;
      continue;
    end if;
    if not arnite_private.actor_edit_reversible(e) then raise sqlstate 'PT409' using message='Event is not reversible'; end if;
    if e.kind='post' then
      select arnite_private.actor_audit_projection(to_jsonb(p),'post') into current_values from public.arnite_posts p where p.id=e.target for update;
    else
      select arnite_private.actor_audit_projection(to_jsonb(p),'role') into current_values from public.arnite_profiles p where p.id=e.target for update;
    end if;
    if not found or current_values is distinct from e.after_values or
      exists(select 1 from arnite_private.actor_edit_audit n where n.kind=e.kind and n.target=e.target and n.event_id>e.event_id) then
      raise sqlstate 'PT409' using message='A newer edit or missing record prevents undo. Refresh the preview.';
    end if;
    if e.kind='role' then
      -- Existing setter enforces owner protection and current role policy;
      -- never restore owner or override a protected creator account.
      old_role:=e.before_values->>'role';
      if e.target=caller or current_values->>'role'='owner' then raise insufficient_privilege; end if;
      perform arnite_private.set_role(e.target,old_role);
    elsif e.operation='INSERT' then
      update public.arnite_posts set published=false where id=e.target;
    else
      update public.arnite_posts set title=e.before_values->>'title',summary=e.before_values->>'summary',
        body_html=e.before_values->>'body_html',cover_url=e.before_values->>'cover_url',
        cover_alt=e.before_values->>'cover_alt',published=(e.before_values->>'published')::boolean where id=e.target;
      -- Do NOT restore draft_writer_id after publication; otherwise former draft
      -- access could be silently resurrected. Other columns/likes/comments stay.
    end if;
    select max(a.event_id) into compensated from arnite_private.actor_edit_audit a
      where a.kind=e.kind and a.target=e.target and a.event_id>e.event_id and a.actor=caller;
    if compensated is null then raise sqlstate 'PT409' using message='Undo did not produce an audit event'; end if;
    insert into arnite_private.actor_edit_compensations(original_event,compensation_event,owner_actor)
      values(e.event_id,compensated,caller);
    return query select e.event_id,compensated,'compensated'::text;
  end loop;
end $$;
revoke all on function arnite_private.apply_actor_undo(uuid,bigint[]) from public, anon, authenticated, service_role;
