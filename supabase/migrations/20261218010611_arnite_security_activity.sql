-- Read existing GoTrue audit data. This migration does not enable collection, change
-- provider retention, or create a second audit table. Source contract: Supabase Auth's
-- NewAuditLogEntry stores payload.actor_id and payload.action; its own reader scopes
-- records to the nil instance ID. Do not return payload, IP, traits or actor identifiers.
create function arnite_private.security_activity(p_expected_user_id uuid, p_site_wide boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  claims jsonb := auth.jwt();
  current_session text := claims->>'session_id';
  caller_role text;
begin
  if caller is null or p_expected_user_id is distinct from caller or p_site_wide is null
     or claims->>'is_anonymous' = 'true'
     or current_session is null
     or current_session !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise insufficient_privilege using message = 'Security activity is unavailable for this session';
  end if;
  if not exists (
    select 1 from auth.sessions s where s.id = current_session::uuid and s.user_id = caller
      and (s.not_after is null or s.not_after > statement_timestamp())
  ) then
    raise insufficient_privilege using message = 'Security activity is unavailable for this session';
  end if;
  select p.role into caller_role
  from public.arnite_profiles p
  join arnite_private.account_policy_config cfg on cfg.singleton
  join public.arnite_account_acknowledgments a on a.user_id = p.id and a.policy_version = cfg.current_version
  where p.id = caller;
  if caller_role is null or (p_site_wide and caller_role <> 'owner') then
    raise insufficient_privilege using message = 'Security activity is unavailable for this session';
  end if;

  return (
    select coalesce(jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object('at', e.at, 'kind', e.kind, 'account_ref', e.account_ref))
      order by e.at desc, e.sort_id desc
    ), '[]'::jsonb)
    from (
      select l.created_at as at, l.id as sort_id, l.payload->>'action' as kind,
        case when p_site_wide then left(encode(sha256(convert_to('arnite-audit-account:v1:' || actor.id::text, 'UTF8')), 'hex'), 12) end account_ref
      from auth.audit_log_entries l
      join public.arnite_profiles actor on actor.id::text = l.payload->>'actor_id'
      where l.instance_id = '00000000-0000-0000-0000-000000000000'::uuid
        and l.created_at >= statement_timestamp() - interval '30 days'
        and l.created_at <= statement_timestamp()
        and (p_site_wide or actor.id = caller)
        and l.payload->>'action' in (
          'login', 'logout', 'user_signedup', 'user_recovery_requested', 'user_updated_password',
          'identity_linked', 'identity_unlinked', 'factor_in_progress', 'factor_unenrolled',
          'verification_attempted', 'passkey_created', 'passkey_deleted'
        )
      order by l.created_at desc, l.id desc
      limit 50
    ) e
  );
end;
$$;
revoke all on function arnite_private.security_activity(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function arnite_private.security_activity(uuid, boolean) to authenticated;

create function public.arnite_security_activity(p_expected_user_id uuid, p_site_wide boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select arnite_private.security_activity(p_expected_user_id, p_site_wide)
$$;
revoke all on function public.arnite_security_activity(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.arnite_security_activity(uuid, boolean) to authenticated;
