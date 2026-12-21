# Arnite write-rate limits (draft rollout)

These PostgreSQL limits complement, not replace, Vercel's edge limits and Supabase Auth's provider-level limits. They count rows processed by successful transactions; invalid requests, failed writes, network traffic, and blocked upstream calls need separate edge/provider controls.

| Per signed-in account | Writes per minute | Owner treatment |
| --- | ---: | --- |
| Add comments | 6 | Same |
| Add likes | 30 | Same |
| Remove likes | 30 | Same |
| Rename own profile | 10 | Exempt based on current DB role |
| Assign roles | 12 | Same |
| Direct comment moderation removal | 30 | Same |
| Create/edit/publish blog posts | 20 combined | Exempt based on current DB role |

Homepage editing already requires owner authorization and stays uncapped by these ordinary mutation quotas. The acknowledgment table already allows just one successful insertion per account and active policy version; the rollout does not add a policy/recovery hurdle. Login, OTP, recovery, Vercel DDoS/rate limits, newsletter, push, role permissions, MFA, and account restrictions are unchanged. Internal database cascades do not consume a browser mutation allowance. Do not move the exemption to a client flag, claim, or HTTP header.

Validate against a disposable PostgreSQL database using `psql -X -f tests/db/write-rate-limits.sql`. Then verify the merged release candidate in isolated Supabase/PostgREST with synthetic owner, staff, and member credentials: SQLSTATE PT429 becomes HTTP 429, role and moderation checks still apply, owner exemption only covers profile/blog editor saves, and owner recovery/OTP still reach the existing provider controls. Run the active moderation/authorization migration suite together before a production change.

Rollback: remove the four new triggers and restore the previous body of `arnite_private.limit_write()` from migration `20261211035237` using a new migration. Do not delete the existing private counter table, Auth configuration, policy acknowledgments, or user data.
