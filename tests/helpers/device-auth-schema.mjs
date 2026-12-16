// Supabase-owned columns and cascades relied on by the Arnite Active devices migration.
export const deviceAuthSchema = `
  create table auth.sessions (
    id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz,
    not_after timestamptz,
    user_agent text,
    oauth_client_id uuid
  );
  create table auth.refresh_tokens (
    id bigint generated always as identity primary key,
    session_id uuid references auth.sessions(id) on delete cascade
  );
  create function auth.jwt() returns jsonb language sql stable as
    'select coalesce(nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb, ''{}''::jsonb)';
`
