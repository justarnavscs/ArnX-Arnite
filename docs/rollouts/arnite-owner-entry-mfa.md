# Owner entry MFA (dormant draft; not production-ready)
- Native Supabase password and OAuth already authenticate server-side. Browser `getSession` is session state, not proof; RLS verifies token, but AAL1 Owner directory access currently exists.
- Gate only the original Owner; after password/OAuth, require live native AAL2 backed by verified TOTP and current Auth session. Existing AAL2 session can remain; no artificial login delay.
- SQL proposal is disabled by default; restrictive profile policy and existing staff helper are the first covered server boundaries. No production migration. Complete inventory and tests for all direct REST/RPC and Node server endpoints before any activation. Especially owner-only role/push/newsletter/site publish/analytics, direct owner role branches and public SECURITY DEFINER entry points: do not assume UI or is_staff covers them. Existing fresh-action MFA requirements remain.
- Enrollment and password recovery remain distinct; reset route unaffected. Verify two independently stored native factors, prove backup factor and recovery route work in isolated hosted rehearsal, confirm owner controlled recovery, then obtain precise staged approval. No bypass or forced lockout.
- Supabase native CAPTCHA protection remains unverified from this change; previous verified state frontend Turnstile only, provider secret/account Attack Protection settings must be verified separately.

## Exact-main follow-up (f24ef232)
This remains partial and MUST NOT be activated. Existing direct Owner paths bypass
the new is_staff fence: newsletter server requireOwner uses Auth user, DB role
and policy acknowledgment but not AAL2; homepage owner draft read/update and
publish RPC use my_role; notification activity, account control RPCs and other
owner-specific SQL role checks need explicit live proof. Push has a scoped
fresh-MFA path for guarded delegation; review all Owner modes. Drive gateway
requires signed AAL2/current session, and traffic snapshot and staff directory
proposals separately call native live proof. None of these findings establishes
whole-site enforcement; enumerate and fence each privileged operation before
enablement. Preserve own-account bootstrap, sign-out, reset and independent
factor enrollment/recovery.
A disposable local extension uses GoTrue-issued native AAL1/AAL2 tokens and
two generated TOTP factors, checks disabled state, own profile bootstrap,
AAL1 denial for other directory rows, AAL2 admission, stale JWT and revoked
session denial. The same dedicated runner remains loopback-only, no hosted
credentials. Browser reset path remains outside AuthProvider; actual owner
independent device/recovery verification and hosted recovery rehearsal must
be performed before activation. Local backup simulation does not prove real
account recovery. No production migration or flags.
