-- Run only in a disposable project after loading the draft fixture.
begin;
select vault.create_secret(
  pg_catalog.encode(extensions.gen_random_bytes(32), 'hex'), 'arnite_deleted_account_cooldown_hmac'
);
insert into arnite_private.deleted_account_cooldown values
  ('email', arnite_private.deleted_account_subject_mac('email','sandbox@example.test'), pg_catalog.now() + interval '1 hour'),
  ('email', arnite_private.deleted_account_subject_mac('email','expired@example.test'), pg_catalog.now() - interval '1 hour'),
  ('github', arnite_private.deleted_account_subject_mac('github','9000001'), pg_catalog.now() + interval '1 hour');
do $$
begin
  if arnite_private.deleted_account_claim_is_blocked('email','sandbox@example.test') then
    raise exception 'default gate is not inactive';
  end if;
  if pg_catalog.has_function_privilege('authenticated', 'arnite_private.reserve_deleted_account_claims(uuid)', 'EXECUTE')
     or pg_catalog.has_function_privilege('service_role', 'arnite_private.reserve_deleted_account_claims(uuid)', 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', 'arnite_private.block_deleted_email_on_auth_create(jsonb)', 'EXECUTE')
     or not pg_catalog.has_function_privilege('supabase_auth_admin', 'arnite_private.block_deleted_email_on_auth_create(jsonb)', 'EXECUTE') then
    raise exception 'cooldown ACL mismatch';
  end if;
end;
$$;
update arnite_private.deleted_account_cooldown_config set enforcing = true;
do $$
begin
  if not arnite_private.deleted_account_claim_is_blocked('email',' SANDBOX@EXAMPLE.TEST ')
     or arnite_private.deleted_account_claim_is_blocked('email','expired@example.test')
     or arnite_private.deleted_account_claim_is_blocked('email','someone-else@example.test')
     or not arnite_private.deleted_account_claim_is_blocked('github','9000001') then
    raise exception 'lookup, expiry or identity handling mismatch';
  end if;
  if (arnite_private.block_deleted_email_on_auth_create('{"user":{"email":"sandbox@example.test"}}') #>> '{error,http_code}') is distinct from '422'
     or arnite_private.block_deleted_email_on_auth_create('{"user":{"email":"someone-else@example.test","user_metadata":{"email":"sandbox@example.test"}}}') is distinct from '{}'::jsonb then
    raise exception 'hook outcome or metadata trust mismatch';
  end if;
end;
$$;
create temporary table synthetic_identities (provider text, provider_id text);
create trigger synthetic_identity_guard before insert on synthetic_identities
for each row execute function arnite_private.block_deleted_github_identity();
do $$
begin
  begin
    insert into synthetic_identities values ('github','9000001');
    raise exception 'blocked GitHub identity inserted';
  exception when insufficient_privilege then null;
  end;
  insert into synthetic_identities values ('github','9000002');
end;
$$;
rollback;
