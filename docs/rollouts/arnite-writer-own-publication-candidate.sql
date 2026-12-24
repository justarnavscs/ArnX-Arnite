-- Candidate only. Do not apply automatically. Use a real migration after provider rehearsal.
-- Keep exact own-draft USING access, existing writer insert check and protected
-- draft_writer_id column. The existing before-update trigger clears the author
-- association on publication, so archiving never gives the writer access again.
alter policy arnite_writer_update_own_draft on public.arnite_posts
  using (not published and draft_writer_id = (select auth.uid()) and (select arnite_private.my_role()) = 'writer')
  with check (
    (select arnite_private.my_role()) = 'writer' and
    ((not published and draft_writer_id = (select auth.uid())) or (published and draft_writer_id is null))
  );
