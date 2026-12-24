# Targeted ASVS-informed source review — 24 December 2026
Reviewed the user-owned Arnite main at 88333b6327b84b17ba409eb157998c354a83d498. These are source review observations, not a complete ASVS audit, penetration test or certification. Reference: https://owasp.org/projects/ASVS/ and https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html .

## Verified in reviewed source and fixtures
- Published article SSR queries exact IDs through URLSearchParams, filters responses by publication and ID, escapes titles, summaries and paragraphs, and escapes JSON-LD. Browser article markup uses DOMPurify with restricted tags and checked HTTPS/relative links. 
- Blog cover proxy accepts only exact published row/filename and fixed Supabase bucket origin, forbids redirects, enforces raster type/signature and bounded size.
- Push endpoint allowlist restricts known FCM/Mozilla/Apple endpoints, no redirects, validates keys, owner role, bounded batch, cooldown and consent claims; newsletter provider URL fixed, typed JSON and exact-origin/Fetch Metadata checks; both use separate service credentials server-side. Origin is CSRF signal, not authentication.
- Existing RLS role tests cover own Writer draft restrictions, hidden authorization metadata, role mutation limitations, archived comment restrictions; security activity tests prevent private details leakage and unauthorized access. Role setters lock rows and deny changing original owner.
- Browser key checks reject obvious service keys and secret-named VITE variables, CSP/headers configured, production source maps rejected. These are not full git-history/secret scans.
- Supabase is authoritative. UI role/route visibility never substitutes for RLS. New identity generation guard prevents outdated async profile reads from repopulating old local account state after explicit signout or account changes; real API auth enforcement still required.

## Remaining explicit gates
- Ordinary role change RPC still accepts Admin and can grant Admin, and does not require current MFA on this path. User's stricter policy needs #88 successor and tested provider gate; do not replace this independently.
- MFA enrollment/verification is not a universal current-session gate. Account restrictions are limited canary/require hosted operator activation: #80/#92. Existing owner session risk remains until signed provider freshness and revocation are enforced for every sensitive write, including server mail/push. No actual user accounts touched.
- Public editorial storage objects may remain directly retrievable by known public object URLs after unpublishing. A private-object/public-proxy redesign would require controlled migration and cache invalidation; no changes in this patch. Cover proxy does not authorize direct storage URLs. 
- WAF SQL injection rule was previously log-only, public Supabase direct API outside Vercel WAF; do not claim immunity. Bound parameterization, RLS and body validation are primary. Full production WAF status/credential scan/load test were not independently repeated here.
- Separate #67 profile-photo, #85 CAPTCHA, #88 role step-up and #92 moderation must not be silently activated as part of this review.
