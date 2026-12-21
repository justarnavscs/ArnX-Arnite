-- Run against synthetic Auth/Storage/application schema in an isolated DB only.
begin;
select vault.create_secret(
  pg_catalog.encode(extensions.gen_random_bytes(32), 'hex'), 'arnite_deleted_account_cooldown_hmac'
);
do $$
declare
  a constant uuid := '00000000-0000-4000-8000-000000000001';
  b constant uuid := '00000000-0000-4000-8000-000000000002';
  a1 constant uuid := '10000000-0000-4000-8000-000000000001';
  a2 constant uuid := '10000000-0000-4000-8000-000000000002';
  b1 constant uuid := '10000000-0000-4000-8000-000000000003';
  proof uuid;
  before_delete timestamptz;
begin
  insert into auth.users (id,email,email_confirmed_at) values
    (a,'Alice@example.test',statement_timestamp()),(b,'owner@example.test',statement_timestamp());
  insert into public.arnite_profiles (id,role) values (a,'commenter'),(b,'owner');
  insert into auth.sessions (id,user_id) values (a1,a),(a2,a),(b1,b);
  insert into auth.identities (user_id,provider,provider_id) values (a,'github','70001');
  insert into public.arnite_comments (user_id,author_name,body) values
    (a,'A personal name','A personal comment'),(b,'Other author','Unrelated comment');
  insert into public.arnite_likes (user_id) values (a),(b);
  insert into arnite_private.push_subscriptions (user_id) values (a),(b);
  begin
    perform public.arnite_issue_verified_deletion_proof(a,a1);
    raise exception 'Disabled default failed';
  exception when insufficient_privilege then null; end;
  if has_function_privilege('anon','public.arnite_finalize_self_deletion(uuid,uuid,uuid)','execute')
     or has_function_privilege('authenticated','public.arnite_finalize_self_deletion(uuid,uuid,uuid)','execute')
     or has_function_privilege('authenticated','public.arnite_issue_verified_deletion_proof(uuid,uuid)','execute')
     or not has_function_privilege('service_role','public.arnite_finalize_self_deletion(uuid,uuid,uuid)','execute')
     or not has_function_privilege('service_role','public.arnite_issue_verified_deletion_proof(uuid,uuid)','execute') then
    raise exception 'Grant boundary failed';
  end if;
  update arnite_private.deleted_account_cooldown_config set enforcing=true,self_deletion_enabled=true;
  begin
    perform public.arnite_issue_verified_deletion_proof(b,b1);
    raise exception 'Owner protection failed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.arnite_issue_verified_deletion_proof(a,b1);
    raise exception 'Foreign session issuance failed';
  exception when insufficient_privilege then null; end;
  proof := public.arnite_issue_verified_deletion_proof(a,a1);
  begin
    perform public.arnite_issue_verified_deletion_proof(a,a2);
    raise exception 'Outstanding-proof issuance cap failed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.arnite_finalize_self_deletion(a,a2,proof);
    raise exception 'Session binding failed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.arnite_finalize_self_deletion(a,a1,gen_random_uuid());
    raise exception 'Random proof accepted';
  exception when insufficient_privilege then null; end;
  update public.arnite_profiles set role='admin' where id=a;
  begin
    perform public.arnite_finalize_self_deletion(a,a1,proof);
    raise exception 'Staff promotion protection failed';
  exception when insufficient_privilege then null; end;
  update public.arnite_profiles set role='commenter' where id=a;
  update auth.sessions set not_after=statement_timestamp() where id=a1;
  begin
    perform public.arnite_finalize_self_deletion(a,a1,proof);
    raise exception 'Expired session accepted';
  exception when insufficient_privilege then null; end;
  update auth.sessions set not_after=null where id=a1;
  update arnite_private.account_deletion_proofs set verified_at=statement_timestamp()-interval '5 minutes' where id=proof;
  begin
    perform public.arnite_finalize_self_deletion(a,a1,proof);
    raise exception 'Expired proof accepted';
  exception when insufficient_privilege then null; end;
  proof := public.arnite_issue_verified_deletion_proof(a,a1);
  insert into arnite_private.account_deletion_holds (user_id) values (a);
  begin
    perform public.arnite_finalize_self_deletion(a,a1,proof);
    raise exception 'External hold accepted';
  exception when insufficient_privilege then null; end;
  delete from arnite_private.account_deletion_holds where user_id=a;
  insert into storage.objects (owner_id) values (a::text);
  begin
    perform public.arnite_finalize_self_deletion(a,a1,proof);
    raise exception 'Auth deletion with Storage objects accepted';
  exception when insufficient_privilege then null; end;
  delete from storage.objects where owner_id=a::text;
  create table public.synthetic_fk_hold (id uuid references auth.users(id) on delete restrict);
  insert into synthetic_fk_hold values (a);
  begin
    perform public.arnite_finalize_self_deletion(a,a1,proof);
    raise exception 'Expected final delete FK failure';
  exception when restrict_violation or foreign_key_violation then null; end;
  if not exists(select 1 from arnite_private.account_deletion_proofs where id=proof)
     or not exists(select 1 from public.arnite_comments where user_id=a)
     or (select count(*) from auth.sessions where user_id=a) <> 2
     or exists(select 1 from arnite_private.deleted_account_cooldown) then
    raise exception 'Deletion rollback was not atomic';
  end if;
  delete from synthetic_fk_hold where id=a;
  before_delete := statement_timestamp();
  if not public.arnite_finalize_self_deletion(a,a1,proof) then
    raise exception 'Successful deletion was not acknowledged';
  end if;
  if exists(select 1 from auth.users where id=a)
     or exists(select 1 from auth.sessions where user_id=a)
     or exists(select 1 from arnite_private.account_deletion_proofs where user_id=a)
     or exists(select 1 from public.arnite_profiles where id=a)
     or exists(select 1 from public.arnite_comments where author_name='A personal name' or body='A personal comment')
     or exists(select 1 from public.arnite_likes where user_id=a)
     or exists(select 1 from arnite_private.push_subscriptions where user_id=a)
     or not exists(select 1 from auth.users where id=b)
     or not exists(select 1 from auth.sessions where user_id=b)
     or not exists(select 1 from public.arnite_comments where user_id=b) then
    raise exception 'Erasure or unrelated-user isolation mismatch';
  end if;
  if not arnite_private.deleted_account_claim_is_blocked('email','alice@EXAMPLE.TEST')
     or not arnite_private.deleted_account_claim_is_blocked('github','70001')
     or (select count(*) from arnite_private.deleted_account_cooldown) <> 2
     or exists(select 1 from arnite_private.deleted_account_cooldown where expires_at<>before_delete+interval '720 hours') then
    raise exception 'Cooldown was not recorded atomically';
  end if;
  begin
    perform public.arnite_finalize_self_deletion(a,a1,proof);
    raise exception 'Consumed proof replay accepted';
  exception when insufficient_privilege then null; end;
end;
$$;
rollback;
