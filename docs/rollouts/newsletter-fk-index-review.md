# Review-only newsletter delivery foreign key index

Live Supabase Performance Advisor 2026-12-26 reported
arnite_newsletter.deliveries_member_id_fkey has no covering index.

Proposal: an ordinary btree index on arnite_newsletter.deliveries(member_id).
This supports the foreign-key lookup on parent updates/deletes and member-based
queries. It will not necessarily improve queue scans over different leading
columns. It costs storage plus write maintenance; the live advisor warning is
not evidence of a current bottleneck. Do not remove the unused delivery-queue
index or alter any RLS, grants, constraints or other queries.

Before approval, inspect only catalog definitions (including validity and
leading columns), table size and aggregate pg_stat_user_tables; compare query
plans on realistic synthetic data. If qualified, separately schedule a
production-safe concurrent index build outside a transaction; confirm no
same-name invalid/incorrect index and disk headroom. Candidate SQL (NOT applied):

```sql
CREATE INDEX CONCURRENTLY arnite_deliveries_member_id_idx
ON arnite_newsletter.deliveries (member_id);
```

Recheck pg_index validity and advisor; if the build fails, inspect invalid
index state before retrying. Rollback would require separately reviewed
DROP INDEX CONCURRENTLY. No production schema change has occurred.
