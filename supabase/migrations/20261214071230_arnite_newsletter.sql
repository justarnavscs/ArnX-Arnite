-- No list, consent records, or mail queue are reachable with a browser Data API key.
create schema if not exists arnite_newsletter;
revoke all on schema arnite_newsletter from public, anon, authenticated;
grant usage on schema arnite_newsletter to service_role;

create table arnite_newsletter.members (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (length(email) between 3 and 254 and email = lower(email)),
  newsletter boolean not null default false,
  post_alerts boolean not null default false,
  newsletter_at timestamptz,
  post_alerts_at timestamptz,
  newsletter_notice text,
  post_alerts_notice text,
  last_requested timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  pending_hash text unique check (pending_hash ~ '^[0-9a-f]{64}$'),
  pending_until timestamptz,
  pending_newsletter boolean not null default false,
  pending_post_alerts boolean not null default false,
  pending_notice text,
  check (not newsletter or (newsletter_at is not null and newsletter_notice is not null)),
  check (not post_alerts or (post_alerts_at is not null and post_alerts_notice is not null))
);
create index arnite_newsletter_members_cleanup on arnite_newsletter.members(changed_at) where not newsletter and not post_alerts;
create table arnite_newsletter.rate (
  key text primary key,
  window_start timestamptz not null,
  hits integer not null check (hits > 0)
);
create index arnite_newsletter_rate_cleanup on arnite_newsletter.rate(window_start);

create table arnite_newsletter.campaigns (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  category text not null check (category in ('newsletter', 'post_alerts')),
  post_id uuid,
  subject text not null check (length(subject) between 1 and 120 and subject !~ '[[:cntrl:]]'),
  message text not null check (length(message) between 1 and 6000),
  sender text not null check (length(sender) between 3 and 254),
  postal text not null check (length(postal) between 8 and 350),
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  expires_at timestamptz not null default now() + interval '12 hours',
  check ((category = 'post_alerts') = (post_id is not null))
);
create index arnite_newsletter_campaigns_owner on arnite_newsletter.campaigns(owner_id, created_at desc);
create table arnite_newsletter.deliveries (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references arnite_newsletter.campaigns(id) on delete cascade,
  member_id uuid not null references arnite_newsletter.members(id) on delete cascade,
  consent_at timestamptz not null,
  state text not null default 'pending' check (state in ('pending', 'leased', 'accepted', 'skipped', 'failed')),
  lease_id uuid,
  lease_until timestamptz,
  attempts integer not null default 0 check (attempts between 0 and 5),
  retry_at timestamptz not null default now(),
  provider_id text,
  unique(campaign_id, member_id)
);
create index arnite_newsletter_delivery_queue on arnite_newsletter.deliveries(campaign_id, state, retry_at);

alter table arnite_newsletter.members enable row level security;
alter table arnite_newsletter.rate enable row level security;
alter table arnite_newsletter.campaigns enable row level security;
alter table arnite_newsletter.deliveries enable row level security;
revoke all on all tables in schema arnite_newsletter from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema arnite_newsletter to service_role;
-- Only the existing columns the dispatch query needs; these are server-side grants.
grant select (id, role) on public.arnite_profiles to service_role;
grant select (id, title, summary, published) on public.arnite_posts to service_role;

create function public.arnite_newsletter_dispatch(action text, args jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $function$
declare
  member arnite_newsletter.members%rowtype;
  campaign arnite_newsletter.campaigns%rowtype;
  delivery arnite_newsletter.deliveries%rowtype;
  actor uuid;
  requested_id uuid;
  now_at timestamptz := statement_timestamp();
  changed integer;
  rate_key text;
  rate_limit integer;
  n integer;
  alerts boolean;
  news boolean;
  report jsonb;
  post_title text;
  post_summary text;
begin
  if action in ('prepare','campaigns','status','approve','claim','finish','prune') then
    actor := (args->>'actor')::uuid;
    if not exists (select 1 from public.arnite_profiles p where p.id = actor and p.role = 'owner') then
      raise insufficient_privilege using message = 'Owner authorization required';
    end if;
  end if;

  if action = 'subscribe' then
    -- Apply the three limits before touching email state. Keys are HMACs where personal.
    foreach rate_key in array array['subscribe-global', args->>'ip_key', args->>'email_key'] loop
      if rate_key is null or length(rate_key) > 80 then raise invalid_parameter_value; end if;
      rate_limit := case when rate_key = 'subscribe-global' then 80 when rate_key like 'ip:%' then 6 else 3 end;
      insert into arnite_newsletter.rate as r(key,window_start,hits) values(rate_key,now_at,1)
      on conflict(key) do update set
        window_start = case when r.window_start <= now_at - interval '1 hour' then now_at else r.window_start end,
        hits = case when r.window_start <= now_at - interval '1 hour' then 1 else r.hits+1 end
      where r.window_start <= now_at - interval '1 hour' or r.hits < rate_limit
      returning hits into n;
      if n is null then return '{"queued":false}'::jsonb; end if;
    end loop;
    delete from arnite_newsletter.rate where window_start < now_at - interval '2 hours';
    news := coalesce((args->>'newsletter')::boolean,false);
    alerts := coalesce((args->>'post_alerts')::boolean,false);
    if not news and not alerts then raise invalid_parameter_value; end if;
    insert into arnite_newsletter.members as m
      (email,pending_hash,pending_until,pending_newsletter,pending_post_alerts,pending_notice)
    values (args->>'email',args->>'hash',now_at + interval '48 hours',news,alerts,'email-opt-in-2026-12-14')
    on conflict(email) do update set
      pending_hash=excluded.pending_hash, pending_until=excluded.pending_until,
      pending_newsletter=excluded.pending_newsletter, pending_post_alerts=excluded.pending_post_alerts,
      pending_notice=excluded.pending_notice, last_requested=now_at
    where m.pending_hash is null or m.last_requested <= now_at - interval '30 minutes'
    returning m.id into requested_id;
    return jsonb_build_object('queued',requested_id is not null);
  elsif action = 'cancel_token' then
    update arnite_newsletter.members set pending_hash=null,pending_until=null,
      pending_newsletter=false,pending_post_alerts=false,pending_notice=null
    where pending_hash = args->>'hash';
    return '{}'::jsonb;
  elsif action = 'confirm' then
    update arnite_newsletter.members m set
      newsletter=(m.newsletter or m.pending_newsletter), post_alerts=(m.post_alerts or m.pending_post_alerts),
      newsletter_at=case when m.pending_newsletter and not m.newsletter then now_at else m.newsletter_at end,
      post_alerts_at=case when m.pending_post_alerts and not m.post_alerts then now_at else m.post_alerts_at end,
      newsletter_notice=case when m.pending_newsletter and not m.newsletter then m.pending_notice else m.newsletter_notice end,
      post_alerts_notice=case when m.pending_post_alerts and not m.post_alerts then m.pending_notice else m.post_alerts_notice end,
      changed_at=now_at,
      pending_hash=null, pending_until=null, pending_newsletter=false,pending_post_alerts=false,pending_notice=null
    where m.pending_hash=args->>'hash' and m.pending_until>now_at
    returning * into member;
    if not found then return null; end if;
    return jsonb_build_object('id',member.id,'newsletter',member.newsletter,'post_alerts',member.post_alerts);
  elsif action in ('preferences','withdraw','one_click') then
    requested_id := (args->>'id')::uuid;
    if action = 'preferences' then
      select * into member from arnite_newsletter.members where id=requested_id;
    else
      news := coalesce((args->>'stop_newsletter')::boolean,false) or action = 'one_click';
      alerts := coalesce((args->>'stop_alerts')::boolean,false) or action = 'one_click';
      update arnite_newsletter.members m set newsletter=m.newsletter and not news,
        post_alerts=m.post_alerts and not alerts, pending_hash=null, pending_until=null,
        pending_newsletter=false,pending_post_alerts=false,pending_notice=null,
        changed_at=case when (m.newsletter and news) or (m.post_alerts and alerts) then now_at else m.changed_at end
      where id=requested_id returning * into member;
    end if;
    if not found then return null; end if;
    return jsonb_build_object('newsletter',member.newsletter,'post_alerts',member.post_alerts);
  elsif action = 'prune' then
    delete from arnite_newsletter.members
    where not newsletter and not post_alerts
      and (pending_until is null or pending_until < now_at)
      and greatest(changed_at,last_requested) < now_at - interval '30 days';
    get diagnostics changed=row_count;
    delete from arnite_newsletter.rate where window_start < now_at - interval '2 hours';
    delete from arnite_newsletter.campaigns where expires_at < now_at - interval '90 days';
    return jsonb_build_object('removed',changed);
  elsif action = 'prepare' then
    if args->>'category' = 'post_alerts' then
      requested_id := (args->>'post_id')::uuid;
      select left(regexp_replace(p.title, '[[:cntrl:]]', ' ', 'g'), 120),p.summary into post_title,post_summary from public.arnite_posts p where p.id=requested_id and p.published=true;
      if not found then return null; end if;
    else
      post_title := args->>'subject'; post_summary := args->>'message';
    end if;
    insert into arnite_newsletter.campaigns(owner_id,category,post_id,subject,message,sender,postal)
    values(actor,args->>'category',requested_id,post_title,post_summary,args->>'sender',args->>'postal')
    returning * into campaign;
    insert into arnite_newsletter.deliveries(campaign_id,member_id,consent_at)
    select campaign.id,m.id,case when campaign.category='newsletter' then m.newsletter_at else m.post_alerts_at end
    from arnite_newsletter.members m
    where case when campaign.category='newsletter' then m.newsletter else m.post_alerts end;
    get diagnostics changed=row_count;
    return to_jsonb(campaign) || jsonb_build_object('total',changed);
  elsif action = 'campaigns' then
    select coalesce(jsonb_agg(to_jsonb(recent)),'[]'::jsonb) into report from (
      select c.id,c.category,c.subject,c.approved_at,c.expires_at,c.created_at,
        (select count(*) from arnite_newsletter.deliveries d where d.campaign_id=c.id and d.state in ('pending','leased')) as pending
      from arnite_newsletter.campaigns c where c.owner_id=actor order by c.created_at desc limit 15
    ) recent;
    return report;
  elsif action in ('status','approve','claim','finish') then
    requested_id := (args->>'campaign_id')::uuid;
    select * into campaign from arnite_newsletter.campaigns c where c.id=requested_id and c.owner_id=actor;
    if not found then return null; end if;
    if action='status' then
      select jsonb_build_object(
        'total',count(*),
        'pending',count(*) filter(where d.state in ('pending','leased')),
        'accepted',count(*) filter(where d.state='accepted'),
        'skipped',count(*) filter(where d.state='skipped'),
        'failed',count(*) filter(where d.state='failed'),
        'next_retry',min(d.retry_at) filter(where d.state='pending'),
        'expired',campaign.expires_at <= now_at) into report
      from arnite_newsletter.deliveries d where d.campaign_id=campaign.id;
      return to_jsonb(campaign) || report;
    elsif action='approve' then
      if campaign.expires_at <= now_at then return null; end if;
      if campaign.category='post_alerts' and not exists (select 1 from public.arnite_posts where id=campaign.post_id and published) then return null; end if;
      update arnite_newsletter.campaigns c set approved_at=coalesce(c.approved_at,now_at)
      where c.id=campaign.id returning * into campaign;
      return to_jsonb(campaign);
    elsif action='claim' then
      if campaign.expires_at<=now_at or campaign.approved_at is null then return null; end if;
      if campaign.category='post_alerts' and not exists(select 1 from public.arnite_posts where id=campaign.post_id and published) then return null; end if;
      -- Serialize a single live claim per campaign, update state and return one record.
      perform 1 from arnite_newsletter.campaigns c where c.id=campaign.id for update;
      if exists (select 1 from arnite_newsletter.deliveries d where d.campaign_id=campaign.id and d.state='leased' and d.lease_until>now_at) then return null; end if;
      update arnite_newsletter.deliveries d set state='failed',lease_id=null,lease_until=null
        where d.campaign_id=campaign.id and d.state='leased' and d.lease_until<=now_at and d.attempts>=5;
      update arnite_newsletter.deliveries d set state='skipped',lease_id=null,lease_until=null
        where d.campaign_id=campaign.id and (d.state='pending' or (d.state='leased' and d.lease_until<=now_at))
          and not exists (select 1 from arnite_newsletter.members m where m.id=d.member_id and
            (case when campaign.category='newsletter' then m.newsletter and m.newsletter_at=d.consent_at
            else m.post_alerts and m.post_alerts_at=d.consent_at end));
      select d.* into delivery from arnite_newsletter.deliveries d
        where d.campaign_id=campaign.id and d.attempts<5
          and ((d.state='pending' and d.retry_at<=now_at) or (d.state='leased' and d.lease_until<=now_at))
        order by d.retry_at,d.id limit 1 for update skip locked;
      if not found then return null; end if;
      select * into member from arnite_newsletter.members m where m.id=delivery.member_id
        and (case when campaign.category='newsletter' then m.newsletter and m.newsletter_at=delivery.consent_at
            else m.post_alerts and m.post_alerts_at=delivery.consent_at end);
      if not found then
        update arnite_newsletter.deliveries set state='skipped' where id=delivery.id;
        return null;
      end if;
      update arnite_newsletter.deliveries d set
        state='leased',lease_id=gen_random_uuid(),lease_until=now_at + interval '20 seconds',attempts=d.attempts+1
      where d.id=delivery.id returning * into delivery;
      return jsonb_build_object('id',delivery.id,'lease_id',delivery.lease_id,'email',member.email,'member_id',member.id);
    else
      update arnite_newsletter.deliveries d set
        state=case when args->>'provider_id' is not null then 'accepted'
            when args->>'permanent'='true' or d.attempts>=5 then 'failed' else 'pending' end,
        lease_id=null, lease_until=null,
        provider_id=left(args->>'provider_id',150),
        retry_at=now_at + least(d.attempts,5) * interval '1 minute'
      where d.campaign_id=campaign.id and d.id=(args->>'delivery_id')::uuid
        and d.state='leased' and d.lease_id=(args->>'lease_id')::uuid;
      get diagnostics changed=row_count;
      return jsonb_build_object('recorded',changed=1);
    end if;
  end if;
  raise invalid_parameter_value using message='Unknown action';
end
$function$;
revoke execute on function public.arnite_newsletter_dispatch(text,jsonb) from public, anon, authenticated;
grant execute on function public.arnite_newsletter_dispatch(text,jsonb) to service_role;
