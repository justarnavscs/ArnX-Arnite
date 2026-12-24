-- Separate disabled-by-default general account-control ingress proposal.
-- Not an automatic migration. No changes to existing RLS, Auth hooks, session
-- checks, owner/target policy, canary, or provider state. Only an approved
-- server path with its new env flag/key may call this service-only guard.
begin;
create table arnite_private.general_ingress_rate_windows (
 operation_kind text not null check(operation_kind in ('read','write')),
 dimension text not null check(dimension in ('account','session','network')),
 rate_key text not null check(length(rate_key) between 36 and 64),
 window_minute bigint not null,
 hits smallint not null check(hits between 1 and 90),
 primary key(operation_kind,dimension,rate_key),
 check((dimension='network' and rate_key ~ '^[a-f0-9]{64}$')
    or (dimension in ('account','session') and rate_key ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'))
);
alter table arnite_private.general_ingress_rate_windows enable row level security;
revoke all on arnite_private.general_ingress_rate_windows from public,anon,authenticated,service_role;

create function public.arnite_general_ingress_rate_admit(actor uuid,session_ref uuid,network_key text,operation_kind text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
 win bigint;
 account_cap integer;
 session_cap integer;
 network_cap integer;
 existing_count integer;
 additions integer;
begin
 if actor is null or session_ref is null or network_key is null or network_key !~ '^[a-f0-9]{64}$'
 or operation_kind is null or operation_kind not in ('read','write') then raise invalid_parameter_value; end if;
 -- Existing owner/live provider session assertion: a stale/forged session or
 -- unknown identity must fail before any counter or cleanup write.
 perform arnite_private.general_moderation_owner_session(actor,session_ref,null,false);
 account_cap:=case operation_kind when 'read' then 90 else 24 end;
 session_cap:=case operation_kind when 'read' then 60 else 12 end;
 network_cap:=case operation_kind when 'read' then 75 else 20 end;
 -- Serialize only admissions on this one original-owner route. All counters
 -- consume together or none do. The existing moderation mutation lock is separate.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('arnite:general-ingress-rate:v1'));
 -- Hold this exact live session row for the short counter transaction so a
 -- completed revocation cannot race a later admission write.
 perform 1 from auth.sessions s where s.id=session_ref and s.user_id=actor
  and s.oauth_client_id is null and (s.not_after is null or s.not_after>clock_timestamp()) for share of s;
 if not found then raise insufficient_privilege; end if;
 win:=floor(extract(epoch from clock_timestamp())/60)::bigint;
 if exists(select 1 from arnite_private.general_ingress_rate_windows w where w.window_minute>win) then return false; end if;
 delete from arnite_private.general_ingress_rate_windows w where w.window_minute<win;
 if exists(select 1 from arnite_private.general_ingress_rate_windows w
  where w.operation_kind=arnite_general_ingress_rate_admit.operation_kind and
    ((w.dimension='account' and w.rate_key=actor::text and w.hits>=account_cap)
    or (w.dimension='session' and w.rate_key=session_ref::text and w.hits>=session_cap)
    or (w.dimension='network' and w.rate_key=network_key and w.hits>=network_cap))) then return false; end if;

 -- Never grow an unbounded key table, even if a verified owner rotates
 -- networks or opens many sessions. Only live-window rows participate.
 select count(*)::integer into existing_count from arnite_private.general_ingress_rate_windows;
 select count(*)::integer into additions from (values ('account',actor::text),('session',session_ref::text),('network',network_key)) k(dim,bucket_key)
 where not exists(select 1 from arnite_private.general_ingress_rate_windows w
  where w.operation_kind=arnite_general_ingress_rate_admit.operation_kind and w.dimension=k.dim and w.rate_key=k.bucket_key);
 if existing_count+additions>384 then return false; end if;
 insert into arnite_private.general_ingress_rate_windows as w(operation_kind,dimension,rate_key,window_minute,hits)
 values (arnite_general_ingress_rate_admit.operation_kind,'account',actor::text,win,1),
        (arnite_general_ingress_rate_admit.operation_kind,'session',session_ref::text,win,1),
        (arnite_general_ingress_rate_admit.operation_kind,'network',network_key,win,1)
 on conflict on constraint general_ingress_rate_windows_pkey do update set hits=w.hits+1;
 return true;
end;
$$;
revoke all on function public.arnite_general_ingress_rate_admit(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.arnite_general_ingress_rate_admit(uuid,uuid,text,text) to service_role;
commit;
