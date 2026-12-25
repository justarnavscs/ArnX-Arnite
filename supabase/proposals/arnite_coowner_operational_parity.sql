-- Private, separately gated operational parity. Never grant ownership or role administration.
create table arnite_private.coowner_operations_config (
 singleton boolean primary key default true check(singleton),
 publish_homepage boolean not null default false,
 traffic_analytics boolean not null default false
);
insert into arnite_private.coowner_operations_config(singleton) values(true);
alter table arnite_private.coowner_operations_config enable row level security;
revoke all on table arnite_private.coowner_operations_config from public,anon,authenticated,service_role;
create function arnite_private.require_coowner_operation(capability text) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); creator_id uuid; allowed boolean;
begin
 select case capability when 'publish_homepage' then publish_homepage when 'traffic_analytics' then traffic_analytics else false end
 into allowed from arnite_private.coowner_operations_config where singleton for share;
 if allowed is distinct from true then raise insufficient_privilege; end if;
 select creator into creator_id from arnite_private.coowner_config where singleton and enabled for share;
 if creator_id is null or actor is null or actor=creator_id then raise insufficient_privilege; end if;
 perform 1 from public.arnite_profiles where id=actor and role='co_owner' for share;
 if not found or arnite_private.account_policy_allows_access() is distinct from true then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(actor);
 return actor;
end $$;
revoke all on function arnite_private.require_coowner_operation(text) from public,anon,authenticated,service_role;

create table arnite_private.coowner_homepage_publication_audit (
 event_id bigint generated always as identity primary key, actor uuid not null,
 from_revision integer not null, to_revision integer not null,
 draft_revision integer not null, at timestamptz not null default statement_timestamp()
);
alter table arnite_private.coowner_homepage_publication_audit enable row level security;
revoke all on arnite_private.coowner_homepage_publication_audit from public,anon,authenticated,service_role;
create trigger coowner_homepage_audit_immutable before update or delete or truncate on arnite_private.coowner_homepage_publication_audit
for each statement execute function arnite_private.coowner_audit_immutable();

-- Copy the exact reviewed draft and compare both revisions, no arbitrary content/role writes.
-- Existing validation trigger increments revision and rejects invalid content.
create function arnite_private.coowner_publish_site_draft(expected_draft integer,expected_live integer)
returns setof public.arnite_site_versions
language plpgsql security definer set search_path='' as $$
declare actor uuid; snapshot jsonb; changed public.arnite_site_versions%rowtype;
begin
 actor:=arnite_private.require_coowner_operation('publish_homepage');
 if expected_draft is null or expected_draft<0 or expected_live is null or expected_live<0 then raise invalid_parameter_value; end if;
 select content into snapshot from public.arnite_site_versions where stage='draft' and revision=expected_draft for share;
 if not found then raise sqlstate 'PT409' using message='The draft changed'; end if;
 update public.arnite_site_versions set content=snapshot where stage='published' and revision=expected_live returning * into changed;
 if not found then raise sqlstate 'PT409' using message='The published page changed'; end if;
 insert into arnite_private.coowner_homepage_publication_audit(actor,from_revision,to_revision,draft_revision)
 values(actor,expected_live,changed.revision,expected_draft);
 return next changed;
end $$;
-- Expose only the revision-bound operation; do not add a direct published-row policy.
revoke all on function arnite_private.coowner_publish_site_draft(integer,integer) from public,anon,authenticated,service_role;
grant execute on function arnite_private.coowner_publish_site_draft(integer,integer) to authenticated;
create function public.arnite_coowner_publish_site_draft(expected_draft integer,expected_live integer)
returns setof public.arnite_site_versions language sql security invoker set search_path='' as $$
 select * from arnite_private.coowner_publish_site_draft(expected_draft,expected_live)
$$;
revoke all on function public.arnite_coowner_publish_site_draft(integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.arnite_coowner_publish_site_draft(integer,integer) to authenticated;

-- Only verified site-wide aggregate totals; no individual visitor records or provider credential.
create function arnite_private.coowner_traffic_analytics_snapshot() returns jsonb
language plpgsql security definer set search_path='' as $$
declare snapshot jsonb;
begin
 perform arnite_private.require_coowner_operation('traffic_analytics');
 select case when s.enabled then jsonb_build_object('enabled',true,'window_days',7,'environment','production',
 'observed_at',s.observed_at,'pageviews',s.pageviews,'visitors',s.visitors)
 else jsonb_build_object('enabled',false) end into snapshot
 from arnite_private.traffic_analytics_snapshot s where s.singleton;
 return coalesce(snapshot,jsonb_build_object('enabled',false));
end $$;
revoke all on function arnite_private.coowner_traffic_analytics_snapshot() from public,anon,authenticated,service_role;
grant execute on function arnite_private.coowner_traffic_analytics_snapshot() to authenticated;
create function public.arnite_coowner_traffic_snapshot() returns jsonb language sql security invoker set search_path='' as $$
 select arnite_private.coowner_traffic_analytics_snapshot()
$$;
revoke all on function public.arnite_coowner_traffic_snapshot() from public,anon,authenticated,service_role;
grant execute on function public.arnite_coowner_traffic_snapshot() to authenticated;
