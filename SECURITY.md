# Account setup

- Apply the SQL in `supabase/migrations/` to the intended Supabase project. It creates profiles only for confirmed email accounts, and row-level policies limit members to their own data. Only a database-assigned owner can promote or remove admins.
- Enable email/password auth and require email confirmation. Configure a production SMTP provider. Supabase’s default mailer is for development and only delivers to project team addresses.
- Set the Supabase Site URL to `https://www.arnite.me` and allow the exact redirect URLs `https://www.arnite.me/signin` and `https://www.arnite.me/reset`. Confirmation and recovery use PKCE, so users open the email link in the same browser that requested it.
- Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` on the Vercel production project and redeploy. Keep secret or service-role keys out of client builds.
- After the intended owner signs up and confirms their email, verify their UID in Supabase Authentication. With a database admin session, assign `role = 'owner'` on their row in `public.arnite_profiles` using that exact UID. There can only be one owner.
- Verify signup, email delivery, sign-in, recovery, profile editing, and role boundaries on production. Keep the previous Vercel deployment available for rollback.

## Arnite blogs and roles

The existing verified owner is assigned once by a database administrator. The owner row is protected from deletion and role changes. The owner can assign any other role. Admins can assign roles through Admin, and only the owner can change an existing admin. Moderators can remove blog comments. Commenters can like and comment. Viewers can read public posts.

Owner and admin accounts can compose, save, publish and unpublish posts in the Blog editor. Cover images use HTTPS URLs. The database restricts draft access to editors and the app sanitizes article markup before displaying it.

## Hosted auth settings

- Configure production SMTP and keep email confirmation required. Set the hosted password requirement to 12 characters, with uppercase and lowercase letters, digits, and symbols. The signup and reset forms already enforce these requirements.
- Google and GitHub buttons remain disabled until the corresponding Supabase providers are enabled. See the production sign-in setup below.
- Configure passkeys in the Supabase dashboard for the production origin, then set VITE_SUPABASE_PASSKEYS=true in Vercel and redeploy. Supabase passkey support is experimental.
- To allow users to open email links on another device, set the confirmation template link to https://www.arnite.me/signin?token_hash={{ .TokenHash }} and the recovery template link to https://www.arnite.me/reset?token_hash={{ .TokenHash }}. The existing code-based PKCE links also work in the requesting browser when the redirect URLs are configured. Keep email provider click tracking disabled for these links.

For on-site email verification, include the code from `{{ .Token }}` in the Confirm signup template and link to `https://www.arnite.me/verify`. The verification form also accepts the original Supabase signup link when the email template uses `{{ .ConfirmationURL }}`. Correct the hosted Site URL and redirect allowlist so the existing signup and recovery links return to Arnite.

Supabase Auth applies its own server-side limits to signup, login, confirmation and recovery. The site displays a 60-second resend cooldown for convenience. Postgres also limits successful writes per signed-in account in one-minute windows: 6 comments, 30 likes, 10 display-name changes and 12 role changes. Exceeding a budget returns HTTP 429. The rate-limit counters are private and expire logically at the end of each window.

Both signup and reset accept an original Supabase email link or a code from their respective email templates. The confirmation and recovery forms verify against the project's Auth API. Link-based redirects still require the correct Supabase Site URL and redirect allowlist.

## Visual homepage editor

Apply the owner-site-editor migration before deploying the frontend. Then sign in as the database-assigned owner, go to **Admin panel → Visual site editor**, and open **Edit a field** or click outlined text in the actual homepage preview. **Save private draft** makes the draft available in another tab; **Publish draft** is a separate confirmed action. The publish operation compares both saved revision numbers so a stale tab can't overwrite another tab's draft or live version.

Posts still use the separate **Blog editor**. The homepage editor changes the site's visible copy, links and logo, not page layouts, code, permissions, the static JARVIS project notes, or machine-readable SEO metadata. The homepage keeps checked-in defaults if the public configuration can't be fetched (including in a JavaScript-free prerender). Use trusted image URLs and test published links on mobile. No additional keys or provider are needed.

## Account policy rollout

Apply the account-acknowledgments migration before deploying the frontend. It starts with database enforcement off so the currently live frontend keeps working during rollout. The new frontend requires acknowledgement on signup and records it once the confirmed account explicitly agrees. It does not use untrusted sign-up metadata as a consent record. Guest reading, password recovery and sign-out remain available.

After checking `/privacy`, `/terms`, sign-in, one confirmed account's agreement and public blog access in production, a database administrator can enable the matching version's data-layer guard:

```sql
update arnite_private.account_policy_config
set enforce_account_access = true
where singleton and current_version = '2026-12-14';
```

If the frontend is rolled back or a recorded agreement cannot be reached, turn that flag off before rollback; the ledger can remain. Future policy changes need coordinated page, frontend and private version updates. Never update existing acceptance rows to stand in for a user's new agreement. This is separate from optional marketing and advertising. Advertising is separately opt-in under Settings. Default visits make no Google advertising or font requests.

## Public portfolio and release checks

The public repository, APK and browser assets can be read or copied. Minification and R8 shrink releases, and deployment checks exclude source maps. Authorization lives in backend policies and API checks. Keep credentials and confidential work outside public files, Git history and all client-exposed environment variables.

The production firewall on the arnite project denies recognized AI crawlers and limits JSON POSTs on the push and newsletter routes to 60 per IP per minute. This is project configuration outside Git. The email provider's form-based one-click unsubscribe remains separate. Robots directives are advisory. Public search engines can still index the portfolio. Supabase has its own access controls and quotas outside Vercel.

The production service worker fetches the public homepage from the network first. Only the allowlisted release assets and the bare public homepage enter its cache. Account HTML, login callbacks, query strings, private drafts, notifications and API responses are excluded. Static entries use SHA-384 integrity checks. The browser verifies the Android signing certificate against the public Digital Asset Links statement. See [Android builds](android/README.md).

## Production Google and GitHub sign-in

The buttons read Supabase Auth's provider flags and stay disabled until the matching provider is enabled there. Arnite uses top-level PKCE sign-in in the same browser; the app does not collect OAuth client secrets or request extra provider permissions. Email/password and account policy acknowledgment continue to work independently.

1. Copy the Auth callback URL from this Supabase project's **Authentication → Sign In / Providers**. For the existing Arnite project it is `https://qitdgnsojjjlbjnhmxif.supabase.co/auth/v1/callback`.
2. In [Google Auth Platform](https://console.cloud.google.com/auth/clients), configure the app's branding and audience and create a **Web application** client. Add the Supabase callback URL as an authorized redirect URI. Complete Google's consent/testing and publication steps as applicable. In [GitHub OAuth Apps](https://github.com/settings/developers), create a GitHub **OAuth App**, with homepage `https://www.arnite.me/`, that same Supabase callback as its authorization callback URL, and Device Flow off.
3. Enter each provider's client ID and secret only in that provider's Supabase settings, then enable it. Do not put OAuth secrets in Git repositories, Vercel's VITE variables, or chat.
4. In Supabase URL Configuration set Site URL to `https://www.arnite.me`. Keep exact allowed redirects `https://www.arnite.me/signin` and `https://www.arnite.me/reset`, not a wildcard production preview URL. Provider callbacks go to Supabase; browser sessions return to Arnite's `/signin` in the same browser. Testing against a separate local Auth project requires an exact loopback `/signin` redirect allowlist entry in that project; deployed preview hosts cannot start production OAuth.
5. Verify both providers with an intended non-owner account, including the account-policy gate. Arnite doesn't add account-linking code or expose metadata-based roles. Supabase handles identity linking using its own verified-email rules. Do not enable manual linking just to turn on sign-in.

See Supabase's [Google](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), [GitHub](https://supabase.com/docs/guides/auth/social-sign-in/auth-github), [redirect URL](https://supabase.com/docs/guides/auth/redirect-urls), and [identity-linking](https://supabase.com/docs/guides/auth/auth-identity-linking) guides.

## Active devices

The private account page lists first-party Supabase Auth sessions. It shows coarse browser/platform estimates and sign-in time rounded to a minute, not raw user agents, IPs, locations or live presence. The SQL wrappers require the calling account, its live signed-token session ID and current account-policy acknowledgment. A stale or ended session cannot use these RPCs. Targeted and all-other sign-out keep the current session, other users and third-party OAuth-client sessions untouched.

GoTrue's own sign-out deletes session rows. The migration verifies the live-schema dependency needed here: deletion of an Auth session also deletes its associated refresh tokens through a foreign key. Existing login and Auth-scope settings are not modified. An already-issued bearer token on another device may continue to work on other site routes until Supabase expires it. The device list doesn't claim that closing that session immediately expires such a token.

Apply the Active devices migration before deploying the frontend. Tests run against an isolated Postgres schema and use synthetic sessions. If the migration is absent or disabled, the device page explains that the list is unavailable and does not offer session deletion. See [Supabase sessions](https://supabase.com/docs/guides/auth/sessions) and [GoTrue's logout implementation](https://github.com/supabase/auth/blob/master/internal/models/sessions.go).
