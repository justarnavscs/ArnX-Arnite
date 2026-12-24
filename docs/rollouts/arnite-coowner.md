# Co-owner delegated administrative role (private candidate)
Not a migration or enabled feature. Browser flag VITE_ARNITE_COOWNER_ENABLED defaults off; database config defaults false. Original owner singleton and immutable owner protection are unchanged. Pin existing original owner at proposal install, not an email or browser-supplied identity. Only pinned owner after real fresh TOTP + active provider session can explicitly grant existing verified Admin (who has a verified TOTP factor and confirmed non-banned account), or revoke Co-owner back to Admin. Unexpected target role rejects; no implicit promotion, self change, deletion while Co-owner or promotion to Owner. No account has been assigned.

| Capability | Owner | Co-owner |
|---|---|---|
| Directory, ordinary Admin/Writer/Moderator/Commenter/Viewer role management | existing | yes, signed current AAL2 and fresh TOTP for role changes |
| Blog drafts, editing, publication; comment moderation | existing | yes, signed current AAL2 and verified live factor |
| Homepage edit | existing | draft only; owner alone publishes |
| Assign or revoke Co-owner | pinned creator, separate fresh TOTP | no |
| Remove/edit/demote original owner or create replacement | no | no |
| Native account/IP bans, bulk notification/newsletter, owner logs, private secrets, recovery/reset another user's credentials | existing owner-only controls separately gated | no |
| Help owner recovery | owner controls existing recovery | advisory only: can report incident and maintain ordinary content; no identity verification bypass, recovery code or secret access |

No broad is_staff() change: explicit RLS policies preserve owner-specific paths, existing terms policies and quotas. Co-owner access requires actual signed session and verified live TOTP factor; fresh-role mutations check AMR within 300s and lock provider session/factor rows. Append-only assignment/revocation/delegated role audit is private; no browser visibility or raw credentials. DB superuser retains operational authority so not cryptographically tamper-proof. Rollback disables private flag and revokes Co-owner back to Admin via original owner fresh proof; no owner replacement. Disabled flag removes Co-owner rights immediately, not other roles.

No dependency on denied #80 or dormant #99. Production gates: independently reviewed migration and exact schema/owner identity, native hosted verification on a separate synthetic owner fixture, current session revocation and recovery proof, explicit assignment after verification; member MFA enrollment and recovery independently ready. No production/staging mutations, real record lookup or actual role grant. Native CI uses pre-#80 local migrations only. Browser flag enabled only in mocked CI to test intended conditional UI.
