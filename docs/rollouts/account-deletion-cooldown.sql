-- Experimental, not auto-applied. See account-deletion.md before using.
begin;
create table arnite_private.deleted_account_cooldown (
  subject_kind text not null check (subject_kind in ('email','github')),
  subject_mac bytea not null check (pg_catalog.octet_length(subject_mac) = 32),
  expires_at timestamptz not null,
  primary key (subject_kind, subject_mac)
);
create index deleted_account_cooldown_expires
  on arnite_private.deleted_account_cooldown (expires_at);
alter table arnite_private.deleted_account_cooldown enable row level security;
revoke all on arnite_private.deleted_account_cooldown from public, anon, authenticated, service_role, supabase_auth_admin;

create table arnite_private.deleted_account_cooldown_config (
  singleton boolean primary key default true check (singleton),
  enforcing boolean not null default false
);
insert into arnite_private.deleted_account_cooldown_config default values;
alter table arnite_private.deleted_account_cooldown_config enable row level security;
revoke all on arnite_private.deleted_account_cooldown_config from public, anon, authenticated, service_role, supabase_auth_admin;

-- Provider namespace is part of the keyed input. No email, provider ID, user ID,
-- arbitrary metadata or credentials are retained in the cooldown table.
create function arnite_private.deleted_account_subject_mac(kind text, candidate text)
returns bytea language plpgsql stable security definer set search_path = '' as $$
declare
  canonical text;
  key_hex text;
begin
  case kind
    when 'email' then
      canonical := pg_catalog.lower(pg_catalog.btrim(candidate));
      if canonical is null or pg_catalog.octet_length(canonical) > 320
         or canonical !~ '^[^[:space:]@]+@[^[:space:]@]+$' then
        return null;
      end if;
    when 'github' then
      canonical := candidate;
      if canonical is null or canonical !~ '^[1-9][0-9]{0,29}$' then
        return null;
      end if;
    else return null;
  end case;
  select s.decrypted_secret into strict key_hex
  from vault.decrypted_secrets s where s.name = 'arnite_deleted_account_cooldown_hmac';
  if key_hex is null or key_hex !~ '^[0-9a-fA-F]{64}$' then
    raise exception 'Account protection unavailable' using errcode = '55000';
  end if;
  return extensions.hmac(
    pg_catalog.convert_to(kind || ':' || canonical, 'UTF8'),
    pg_catalog.decode(key_hex, 'hex'), 'sha256'
  );
end;
$$;
revoke all on function arnite_private.deleted_account_subject_mac(text,text)
  from public, anon, authenticated, service_role, supabase_auth_admin;

create function arnite_private.deleted_account_claim_is_blocked(kind text, candidate text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare candidate_mac bytea;
begin
  if not exists (
    select 1 from arnite_private.deleted_account_cooldown_config
    where singleton and enforcing
  ) then return false; end if;
  candidate_mac := arnite_private.deleted_account_subject_mac(kind, candidate);
  return exists (
    select 1 from arnite_private.deleted_account_cooldown
    where subject_kind = kind and subject_mac = candidate_mac
      and expires_at > pg_catalog.statement_timestamp()
  );
end;
$$;
revoke all on function arnite_private.deleted_account_claim_is_blocked(text,text)
  from public, anon, authenticated, service_role, supabase_auth_admin;

-- Private primitive. Call only inside the future self-deletion transaction,
-- after fresh step-up and before the hard delete, never as a separate REST RPC.
create function arnite_private.reserve_deleted_account_claims(subject_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  verified_email text;
  deadline timestamptz := pg_catalog.statement_timestamp() + interval '720 hours';
begin
  if not exists (
    select 1 from arnite_private.deleted_account_cooldown_config
    where singleton and enforcing for share
  ) then
    raise exception 'Account protection unavailable' using errcode = '55000';
  end if;
  select u.email into strict verified_email from auth.users u
  where u.id = subject_id and u.email_confirmed_at is not null and u.deleted_at is null
  for update;
  if arnite_private.deleted_account_subject_mac('email', verified_email) is null then
    raise exception 'Account protection unavailable' using errcode = '55000';
  end if;
  if exists (
    select 1 from public.arnite_profiles p
    where p.id = subject_id and p.role in ('owner','admin','moderator')
  ) then
    raise exception 'Staff must follow the operator removal procedure' using errcode = '42501';
  end if;
  if exists (
    select 1 from auth.identities i where i.user_id = subject_id and i.provider = 'github'
      and arnite_private.deleted_account_subject_mac('github', i.provider_id) is null
  ) then
    raise exception 'Account protection unavailable' using errcode = '55000';
  end if;
  insert into arnite_private.deleted_account_cooldown as existing (subject_kind, subject_mac, expires_at)
  select distinct kind, mac, deadline from (
    select 'email' as kind, arnite_private.deleted_account_subject_mac('email', verified_email) as mac
    union all
    select 'github', arnite_private.deleted_account_subject_mac('github', i.provider_id)
    from auth.identities i where i.user_id = subject_id and i.provider = 'github'
  ) as claims where mac is not null
  on conflict (subject_kind, subject_mac) do update
     set expires_at = greatest(existing.expires_at, excluded.expires_at);
end;
$$;
revoke all on function arnite_private.reserve_deleted_account_claims(uuid)
  from public, anon, authenticated, service_role, supabase_auth_admin;

-- Hook checks Auth's actual email field, not client-editable user_metadata.
-- If an existing Before User Created hook is installed, compose instead of replacing it.
create function arnite_private.block_deleted_email_on_auth_create(event jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if arnite_private.deleted_account_claim_is_blocked('email', event #>> '{user,email}') then
    return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object(
      'http_code', 422, 'message', 'Unable to create this account.'
    ));
  end if;
  return '{}'::jsonb;
end;
$$;
revoke all on function arnite_private.block_deleted_email_on_auth_create(jsonb)
  from public, anon, authenticated, service_role, supabase_auth_admin;
grant usage on schema arnite_private to supabase_auth_admin;
grant execute on function arnite_private.block_deleted_email_on_auth_create(jsonb) to supabase_auth_admin;

-- Opt-in coverage for the stable provider identity even if GitHub email changes.
-- Validate with real hosted GitHub before turning on enforcement. An insert
-- denial must roll back the attempted profile and auth user creation.
create function arnite_private.block_deleted_github_identity()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.provider = 'github'
     and arnite_private.deleted_account_claim_is_blocked('github', new.provider_id) then
    raise exception 'Unable to create this account.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function arnite_private.block_deleted_github_identity()
  from public, anon, authenticated, service_role, supabase_auth_admin;
create trigger arnite_deleted_github_identity_guard
before insert on auth.identities
for each row execute function arnite_private.block_deleted_github_identity();
commit;
