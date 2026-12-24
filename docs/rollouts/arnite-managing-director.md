# Managing Director (MD), private disabled proposal

Explicitly scoped operational role below Co-owner. No real account has been read, promoted, or assigned. **No production migration or deployment.** Requires existing verified Co-owner DB guard phases 1–3; create pinned original Owner config and audit (phase 1), then review the role constraint, transition trigger, assignment RPC and six narrow RLS policies (phase 2). Both server config and VITE_ARNITE_MANAGING_DIRECTOR_ENABLED default off. Do not change ordinary-role setter, owner singleton, any other policy, or shared is_staff().

| Capability | MD |
| --- | --- |
| Read/write/publish blog articles | yes with current AAL2 live factor |
| Moderate existing accessible published comments | yes with current AAL2 live factor |
| Read/edit homepage draft | yes with current AAL2 live factor |
| Publish homepage | no |
| Staff directory/role assignment, moderation account controls, site security logs | no |
| Broadcasts and newsletter sending | no |
| Own account security/recovery | normal own-account access only |

Only original Owner can explicitly upgrade existing verified non-banned Admin with two distinct verified TOTP factors, after fresh signed Owner TOTP within five minutes. Only that Owner can revoke to Admin, even if target's factors are lost or role feature is disabled. Admin/Co-owner/MD can't create MD; MD can't modify own or others' roles, cannot replace creator, can't be deleted while elevated. Other ordinary role routes are still guarded. A role label or JWT user metadata never authorizes anything. If the target has only one factor, keep Admin unchanged and enroll independent backup first. If a factor is lost after assignment, original Owner can revoke to Admin and let that member re-enroll their backup before fresh promotion. Never reset their account or bypass Auth. No physical backup independence proof.

MD uses ordinary Account → Managing Director workspace links and stays outside /admin. UI flag defaults off; DB flag independently disables every new permission. Roll back by switching server flag off and original Owner explicitly revoking elevated accounts through fresh proof. Test exact deployed owner/admin interface, fresh AAL2 and native auth/DB role permissions plus hosted privilege/recovery before activating. No hosted proof claimed.
