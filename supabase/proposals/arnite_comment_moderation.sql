
-- Draft rollout: use the Supabase CLI to create the migration from this file
-- after the isolated and hosted-staging checks in the rollout document.
-- This guard is independent of current RLS policies and write quotas.
create or replace function arnite_private.enforce_comment_language()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  candidate text;
begin
  if new.body is null then return new; end if;
  -- Bound all regex work before normalization and preserve the original body.
  if char_length(new.body) > 2000 then
    raise sqlstate 'PT422' using message = 'Comment exceeds the allowed length.';
  end if;
  candidate := lower(normalize(new.body, NFKC));
  candidate := translate(candidate, U&'\200B\200C\200D\2060\FEFF\00AD', '');
  -- Whole terms only. The Devanagari block includes vowel/combining marks
  -- that are not necessarily part of a locale's alnum class.
  if candidate ~ '(^|[^[:alnum:]_ऀ-ॿ])(fuck(s|ed|er|ers|ing)?|motherfuck(er|ers|ing)|shit(s|ty|ting)?|bullshit|bitch(es)?|asshole(s)?|dickhead(s)?|cunt(s)?|whore(s)?|madarchod|maderchod|behenchod|bhenchod|benchod|chutiya|chutiye|chutiyo|bhosdike|bhosadike|bhosdi?ka|haramzada|haramzade|गांडू|गान्डू|चूतिया|चुतिया|चूतिये|चुतिये|मादरचोद|मादरचौद|बहनचोद|भेनचोद|भोसड़ीके|भोसडीके|हरामज़ादा|हरामजादा)($|[^[:alnum:]_ऀ-ॿ])'
    -- Bounded, high-confidence variants of frequently obfuscated words.
    or candidate ~ '(^|[^[:alnum:]_ऀ-ॿ])(f[*u]ck(ing|er)?|f[ ._-]u[ ._-]c[ ._-]k|sh[1*]t|b[1*]tch|a[5s][5s]h[0o]le)($|[^[:alnum:]_ऀ-ॿ])'
  then
    raise sqlstate 'PT422' using message = 'Please remove offensive language and try again.';
  end if;
  return new;
end;
$$;

revoke all on function arnite_private.enforce_comment_language() from public, anon, authenticated;
create trigger arnite_comment_language_guard
before insert or update of body on public.arnite_comments
for each row execute function arnite_private.enforce_comment_language();
