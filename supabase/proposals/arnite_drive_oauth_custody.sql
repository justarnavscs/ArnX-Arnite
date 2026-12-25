-- Draft only: isolated fixture tests; do not apply or grant in production.
-- The storage backend is not exposed through the Data API. No application grants.
begin;
create table arnite_private.drive_oauth_state (
 digest text primary key check(digest ~ '^[A-Za-z0-9_-]{43}$'),
 owner_id uuid not null, session_id uuid not null,
 browser_digest text not null check(browser_digest ~ '^[A-Za-z0-9_-]{43}$'),
 expires_at timestamptz not null,
 state_ciphertext text check(length(state_ciphertext)<=30040 and state_ciphertext ~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$'),
 receipt_digest text unique check(receipt_digest ~ '^[A-Za-z0-9_-]{43}$'),
 check ((state_ciphertext is null) <> (receipt_digest is null))
);
create table arnite_private.drive_oauth_vault (
 singleton boolean primary key default true check(singleton),
 owner_id uuid not null,
 subject text not null check(subject ~ '^[A-Za-z0-9_-]{1,128}$'),
 key_version integer not null check(key_version between 1 and 2147483647),
 refresh_ciphertext text not null check(length(refresh_ciphertext)<=30040 and refresh_ciphertext ~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$'),
 enrolled_at timestamptz not null default statement_timestamp()
);
alter table arnite_private.drive_oauth_state enable row level security;
alter table arnite_private.drive_oauth_vault enable row level security;
revoke all on arnite_private.drive_oauth_state, arnite_private.drive_oauth_vault from public,anon,authenticated,service_role;

create function arnite_private.drive_original_owner() returns uuid
language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=auth.uid();
begin
 if owner_id is null then raise insufficient_privilege; end if;
 perform 1 from arnite_private.coowner_config c join public.arnite_profiles p on p.id=c.creator
 where c.singleton and c.creator=owner_id and p.role='owner' for update of c for share of p;
 if not found then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(owner_id);
 return owner_id;
end $$;

create function arnite_private.drive_state_insert(digest_arg text,browser_arg text,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 -- Pinned owner config is already locked by drive_original_owner; only one pending record.
 if exists(select 1 from arnite_private.drive_oauth_vault) then raise insufficient_privilege; end if;
 delete from arnite_private.drive_oauth_state where expires_at<=statement_timestamp();
 if exists(select 1 from arnite_private.drive_oauth_state) then raise insufficient_privilege; end if;
 insert into arnite_private.drive_oauth_state(digest,owner_id,session_id,browser_digest,expires_at,state_ciphertext)
 values(digest_arg,actor,sid,browser_arg,statement_timestamp()+interval '5 minutes',cipher_arg);
end $$;

create function arnite_private.drive_state_consume(digest_arg text,browser_arg text,receipt_arg text)
returns text language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid; payload text;
begin
 if receipt_arg is null or receipt_arg !~ '^[A-Za-z0-9_-]{43}$' then raise insufficient_privilege; end if;
 select s.state_ciphertext into payload from arnite_private.drive_oauth_state s
 where s.digest=digest_arg and s.owner_id=actor and s.session_id=sid and s.browser_digest=browser_arg
 and s.expires_at>statement_timestamp() and s.receipt_digest is null for update;
 if not found or payload is null then raise insufficient_privilege; end if;
 update arnite_private.drive_oauth_state set state_ciphertext=null,receipt_digest=receipt_arg
 where digest=digest_arg;
 return payload;
end $$;

create function arnite_private.drive_vault_insert(receipt_arg text,browser_arg text,subject_arg text,key_version_arg integer,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 delete from arnite_private.drive_oauth_state s where s.receipt_digest=receipt_arg
 and s.owner_id=actor and s.session_id=sid and s.browser_digest=browser_arg and s.expires_at>statement_timestamp();
 if not found then raise insufficient_privilege; end if;
 -- A singleton and no update path make overwrite impossible. On conflict the whole operation rolls back.
 insert into arnite_private.drive_oauth_vault(owner_id,subject,key_version,refresh_ciphertext)
 values(actor,subject_arg,key_version_arg,cipher_arg);
end $$;
revoke all on function arnite_private.drive_original_owner() from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_state_insert(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_state_consume(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_vault_insert(text,text,text,integer,text) from public,anon,authenticated,service_role;
commit;
),
 receipt_digest text unique check(receipt_digest ~ '^[A-Za-z0-9_-]{43}$'),
 check ((state_ciphertext is null) <> (receipt_digest is null))
);
create table arnite_private.drive_oauth_vault (
 singleton boolean primary key default true check(singleton),
 owner_id uuid not null,
 subject text not null check(subject ~ '^[A-Za-z0-9_-]{1,128}$'),
 key_version integer not null check(key_version between 1 and 2147483647),
 refresh_ciphertext text not null check(length(refresh_ciphertext)<=30040 and refresh_ciphertext ~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$'),
 enrolled_at timestamptz not null default statement_timestamp()
);
alter table arnite_private.drive_oauth_state enable row level security;
alter table arnite_private.drive_oauth_vault enable row level security;
revoke all on arnite_private.drive_oauth_state, arnite_private.drive_oauth_vault from public,anon,authenticated,service_role;

create function arnite_private.drive_original_owner() returns uuid
language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=auth.uid();
begin
 if owner_id is null then raise insufficient_privilege; end if;
 perform 1 from arnite_private.coowner_config c join public.arnite_profiles p on p.id=c.creator
 where c.singleton and c.creator=owner_id and p.role='owner' for update of c for share of p;
 if not found then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(owner_id);
 return owner_id;
end $$;

create function arnite_private.drive_state_insert(digest_arg text,browser_arg text,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 -- Pinned owner config is already locked by drive_original_owner; only one pending record.
 if exists(select 1 from arnite_private.drive_oauth_vault) then raise insufficient_privilege; end if;
 delete from arnite_private.drive_oauth_state where expires_at<=statement_timestamp();
 if exists(select 1 from arnite_private.drive_oauth_state) then raise insufficient_privilege; end if;
 insert into arnite_private.drive_oauth_state(digest,owner_id,session_id,browser_digest,expires_at,state_ciphertext)
 values(digest_arg,actor,sid,browser_arg,statement_timestamp()+interval '5 minutes',cipher_arg);
end $$;

create function arnite_private.drive_state_consume(digest_arg text,browser_arg text,receipt_arg text)
returns text language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid; payload text;
begin
 if receipt_arg is null or receipt_arg !~ '^[A-Za-z0-9_-]{43}$' then raise insufficient_privilege; end if;
 select s.state_ciphertext into payload from arnite_private.drive_oauth_state s
 where s.digest=digest_arg and s.owner_id=actor and s.session_id=sid and s.browser_digest=browser_arg
 and s.expires_at>statement_timestamp() and s.receipt_digest is null for update;
 if not found or payload is null then raise insufficient_privilege; end if;
 update arnite_private.drive_oauth_state set state_ciphertext=null,receipt_digest=receipt_arg
 where digest=digest_arg;
 return payload;
end $$;

create function arnite_private.drive_vault_insert(receipt_arg text,browser_arg text,subject_arg text,key_version_arg integer,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 delete from arnite_private.drive_oauth_state s where s.receipt_digest=receipt_arg
 and s.owner_id=actor and s.session_id=sid and s.browser_digest=browser_arg and s.expires_at>statement_timestamp();
 if not found then raise insufficient_privilege; end if;
 -- A singleton and no update path make overwrite impossible. On conflict the whole operation rolls back.
 insert into arnite_private.drive_oauth_vault(owner_id,subject,key_version,refresh_ciphertext)
 values(actor,subject_arg,key_version_arg,cipher_arg);
end $$;
revoke all on function arnite_private.drive_original_owner() from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_state_insert(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_state_consume(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_vault_insert(text,text,text,integer,text) from public,anon,authenticated,service_role;
commit;
),
 enrolled_at timestamptz not null default statement_timestamp()
);
alter table arnite_private.drive_oauth_state enable row level security;
alter table arnite_private.drive_oauth_vault enable row level security;
revoke all on arnite_private.drive_oauth_state, arnite_private.drive_oauth_vault from public,anon,authenticated,service_role;

create function arnite_private.drive_original_owner() returns uuid
language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=auth.uid();
begin
 if owner_id is null then raise insufficient_privilege; end if;
 perform 1 from arnite_private.coowner_config c join public.arnite_profiles p on p.id=c.creator
 where c.singleton and c.creator=owner_id and p.role='owner' for update of c for share of p;
 if not found then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(owner_id);
 return owner_id;
end $$;

create function arnite_private.drive_state_insert(digest_arg text,browser_arg text,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 -- Pinned owner config is already locked by drive_original_owner; only one pending record.
 if exists(select 1 from arnite_private.drive_oauth_vault) then raise insufficient_privilege; end if;
 delete from arnite_private.drive_oauth_state where expires_at<=statement_timestamp();
 if exists(select 1 from arnite_private.drive_oauth_state) then raise insufficient_privilege; end if;
 insert into arnite_private.drive_oauth_state(digest,owner_id,session_id,browser_digest,expires_at,state_ciphertext)
 values(digest_arg,actor,sid,browser_arg,statement_timestamp()+interval '5 minutes',cipher_arg);
end $$;

create function arnite_private.drive_state_consume(digest_arg text,browser_arg text,receipt_arg text)
returns text language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid; payload text;
begin
 if receipt_arg is null or receipt_arg !~ '^[A-Za-z0-9_-]{43}$' then raise insufficient_privilege; end if;
 select s.state_ciphertext into payload from arnite_private.drive_oauth_state s
 where s.digest=digest_arg and s.owner_id=actor and s.session_id=sid and s.browser_digest=browser_arg
 and s.expires_at>statement_timestamp() and s.receipt_digest is null for update;
 if not found or payload is null then raise insufficient_privilege; end if;
 update arnite_private.drive_oauth_state set state_ciphertext=null,receipt_digest=receipt_arg
 where digest=digest_arg;
 return payload;
end $$;

create function arnite_private.drive_vault_insert(receipt_arg text,browser_arg text,subject_arg text,key_version_arg integer,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 delete from arnite_private.drive_oauth_state s where s.receipt_digest=receipt_arg
 and s.owner_id=actor and s.session_id=sid and s.browser_digest=browser_arg and s.expires_at>statement_timestamp();
 if not found then raise insufficient_privilege; end if;
 -- A singleton and no update path make overwrite impossible. On conflict the whole operation rolls back.
 insert into arnite_private.drive_oauth_vault(owner_id,subject,key_version,refresh_ciphertext)
 values(actor,subject_arg,key_version_arg,cipher_arg);
end $$;
revoke all on function arnite_private.drive_original_owner() from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_state_insert(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_state_consume(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_vault_insert(text,text,text,integer,text) from public,anon,authenticated,service_role;
commit;
),
 receipt_digest text unique check(receipt_digest ~ '^[A-Za-z0-9_-]{43}$'),
 check ((state_ciphertext is null) <> (receipt_digest is null))
);
create table arnite_private.drive_oauth_vault (
 singleton boolean primary key default true check(singleton),
 owner_id uuid not null,
 subject text not null check(subject ~ '^[A-Za-z0-9_-]{1,128}$'),
 key_version integer not null check(key_version between 1 and 2147483647),
 refresh_ciphertext text not null check(length(refresh_ciphertext)<=30040 and refresh_ciphertext ~ '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$'),
 enrolled_at timestamptz not null default statement_timestamp()
);
alter table arnite_private.drive_oauth_state enable row level security;
alter table arnite_private.drive_oauth_vault enable row level security;
revoke all on arnite_private.drive_oauth_state, arnite_private.drive_oauth_vault from public,anon,authenticated,service_role;

create function arnite_private.drive_original_owner() returns uuid
language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=auth.uid();
begin
 if owner_id is null then raise insufficient_privilege; end if;
 perform 1 from arnite_private.coowner_config c join public.arnite_profiles p on p.id=c.creator
 where c.singleton and c.creator=owner_id and p.role='owner' for update of c for share of p;
 if not found then raise insufficient_privilege; end if;
 perform arnite_private.coowner_require_fresh(owner_id);
 return owner_id;
end $$;

create function arnite_private.drive_state_insert(digest_arg text,browser_arg text,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 -- Pinned owner config is already locked by drive_original_owner; only one pending record.
 if exists(select 1 from arnite_private.drive_oauth_vault) then raise insufficient_privilege; end if;
 delete from arnite_private.drive_oauth_state where expires_at<=statement_timestamp();
 if exists(select 1 from arnite_private.drive_oauth_state) then raise insufficient_privilege; end if;
 insert into arnite_private.drive_oauth_state(digest,owner_id,session_id,browser_digest,expires_at,state_ciphertext)
 values(digest_arg,actor,sid,browser_arg,statement_timestamp()+interval '5 minutes',cipher_arg);
end $$;

create function arnite_private.drive_state_consume(digest_arg text,browser_arg text,receipt_arg text)
returns text language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid; payload text;
begin
 if receipt_arg is null or receipt_arg !~ '^[A-Za-z0-9_-]{43}$' then raise insufficient_privilege; end if;
 select s.state_ciphertext into payload from arnite_private.drive_oauth_state s
 where s.digest=digest_arg and s.owner_id=actor and s.session_id=sid and s.browser_digest=browser_arg
 and s.expires_at>statement_timestamp() and s.receipt_digest is null for update;
 if not found or payload is null then raise insufficient_privilege; end if;
 update arnite_private.drive_oauth_state set state_ciphertext=null,receipt_digest=receipt_arg
 where digest=digest_arg;
 return payload;
end $$;

create function arnite_private.drive_vault_insert(receipt_arg text,browser_arg text,subject_arg text,key_version_arg integer,cipher_arg text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=arnite_private.drive_original_owner(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 delete from arnite_private.drive_oauth_state s where s.receipt_digest=receipt_arg
 and s.owner_id=actor and s.session_id=sid and s.browser_digest=browser_arg and s.expires_at>statement_timestamp();
 if not found then raise insufficient_privilege; end if;
 -- A singleton and no update path make overwrite impossible. On conflict the whole operation rolls back.
 insert into arnite_private.drive_oauth_vault(owner_id,subject,key_version,refresh_ciphertext)
 values(actor,subject_arg,key_version_arg,cipher_arg);
end $$;
revoke all on function arnite_private.drive_original_owner() from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_state_insert(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_state_consume(text,text,text) from public,anon,authenticated,service_role;
revoke all on function arnite_private.drive_vault_insert(text,text,text,integer,text) from public,anon,authenticated,service_role;
commit;
