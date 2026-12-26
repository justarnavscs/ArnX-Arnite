# Profile photo upload budget v2

This proposal is forward-only and must be installed explicitly after an exact hosted ledger body and constraint check. It does not enable the avatar feature, widen privileges, reset counters, or change any user/photo rows.

## Behavior

- Ten processing reservations per account per UTC day; four starts per two-minute fixed burst window. Each admitted start is charged even if validation, decode, storage, or commit fails. A malformed raster inside an accepted request remains metered before any expensive parsing/Sharp decode. Invalid request envelopes still fail early within the existing 1 MB/JSON bound. Existing ingress controls and authentication remain required.
- The existing site-wide 30 starts per UTC day and 2,000 object-reference ceiling are unchanged, along with read quotas, per-key authorization, private immutable storage, pending lease, and cleanup.
- Remove remains independent: its existing ten-per-minute guard still protects deletion and withdrawal, including when either upload allowance is exhausted. No upload allowance is refunded on cancel.
- Database error reasons are static identifiers. Client UI never displays raw SQL or provider text. The response includes a conservative Retry-After for burst/day limits; nightly reset is at midnight UTC. Invalid-image guidance suggests exporting a still JPEG/PNG/WebP under 1 MB.
- Existing account/site attempts are retained. For example, a user with three starts already recorded has seven daily reservations remaining after deployment, subject to the new burst and site limits.

## Safe staged installation and rollback

Run the dedicated synthetic database fixture and HTTP/browser tests. Review the exact current hosted `pg_proc.prosrc`, constraint name/definition, function ACL/owner/security setting and scoped worker grants; the SQL aborts before modification if its exact base function body or old usage check differs. Apply only `arnite-avatar-budget-v2.sql` as a single transaction, preserving original ACL/owner/security definer and all other schema/roles. Verify the new bound, identical ACL, unchanged row counts and counters, and original site/capacity limits. Ensure the source review and production deployment are coordinated; new API reasons degrade safely with an older UI.

For rollback, disable avatar processing if necessary. If reverting the operation function, keep the widened usage constraint temporarily—existing counters above 3 must not be erased. Reverting to the original function reinstates its stricter cap, so users already above 3 cannot upload again before next UTC day; removal remains independent. Restore the old constraint only after a verified migration without counters above 3. Never reset live counters merely to facilitate rollback.

No real user or provider data was tested by this candidate.
