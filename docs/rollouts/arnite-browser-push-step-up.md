# Browser broadcast step-up rollout

This is a staged change. **Do not enable in production from this pull request.** The rest of account sign-in, recovery, reader subscriptions, email and editorial operations are unchanged. App code is ready for a guarded deployment but enforcement is not live until explicitly activated.

The server verifies the bearer with Supabase Auth and reads separately verified JWT claims, accepts only a recent Supabase TOTP AMR entry on an AAL2 account token, and claims the send only when the database still sees that authenticated session, matching verified factor, owner role and active account-policy acknowledgment. The database limits TOTP freshness to five minutes, with up to ten seconds of clock skew. Token refresh time, an AAL2 flag alone, email, and ordinary OAuth login do not count. Credentials or OTPs do not go to the Arnite push endpoint.

1. Apply the reviewed migration in a separate test project. Keep production untouched.
2. Use a dedicated test owner in a test project with synthetic subscribers and no production delivery. Test password login in a fresh browser, stale high-assurance session, a correct app code, a wrong code, explicit send after verification, and harmless reader opt-out. Validate the provider runtime on a same-origin preview deployment with `ARNITE_PUSH_STEP_UP_ROLLOUT=true`. An absent migration or unavailable Auth service must not result in a send.
3. Rehearse the loss-of-device case before activation. Keep control of the separate Supabase organization and Vercel owner recovery routes. Confirm which pre-enrolled authorized owner or approved provider-admin recovery can restore access; don't reset factors or switch to a password-only send as an automatic fallback. First authenticator enrollment can log out the separate publishing browser.
4. With recovery ready and owner approval, apply the migration and deploy the app with the server-only variable set to `true`. After verifying the new deployment, set `legacy_allowed=false` in the rollout row under database administrator control. Confirm old deployments no longer claim sends. When the legacy entry point is closed, redeploying app code without the variable does **not** remove the safeguard.
5. If new step-up cannot verify, keep public access and opt-out working while holding the broadcast. Don't retry an ambiguous send. Restore normal account access through the existing provider recovery flow. Escalate any explicit temporary rollback that reopens legacy broadcasting to the operator and record why.

## Notification Editor role (unassigned)

A Notification Editor can select a public post or broadcast a bounded studio update only via the same verified browser-push claim. The role does not give access to homepage or article editing, staff/roles, newsletter, owner logs, history or raw subscriptions. Normal private account controls remain available. Only the owner can assign or revoke this role, with a fresh authenticator code; verification alone does not change a role. Assignment is blocked until guarded sending is active and the legacy database claim is closed. No role is assigned in this change.

The database stores the sender account ID only in the existing short-lived private broadcast ledger to match the aggregate result to the claimed action; it is not shown in history or exposed through a new read endpoint. Reconcile the role constraint and setter with the unmerged Writer PR #32 before merging either on top of the other.

## Security scope

Origin and API rate limiting remain unchanged. Do not add real-looking API keys, client-visible monitoring tokens or external callbacks as “honeytokens.” If a deception signal is later useful, use an inert identifier under a private, bounded owner log, explicitly separate from authentication and authorization.
