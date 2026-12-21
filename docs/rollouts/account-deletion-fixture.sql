-- Disposable PostgreSQL harness only. Never run in a hosted project.
create role anon; create role authenticated; create role service_role; create role supabase_auth_admin;
create schema auth; create schema arnite_private; create schema extensions; create schema vault; create schema storage;
create extension pgcrypto with schema extensions;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
create table auth.identities (user_id uuid references auth.users(id) on delete cascade, provider text, provider_id text);
create table auth.sessions (id uuid primary key, user_id uuid references auth.users(id) on delete cascade, not_after timestamptz);
create table public.arnite_profiles (id uuid primary key references auth.users(id) on delete cascade, role text);
create table public.arnite_comments (user_id uuid references public.arnite_profiles(id) on delete set null, author_name text, body text);
create table public.arnite_likes (user_id uuid references public.arnite_profiles(id) on delete cascade);
create table arnite_private.push_subscriptions (user_id uuid references public.arnite_profiles(id) on delete cascade);
create table storage.objects (owner_id text, owner uuid);
create table vault.decrypted_secrets (name text unique, decrypted_secret text);
create function vault.create_secret(val text, label text) returns void language sql
as $$ insert into vault.decrypted_secrets values (label, val) $$;
