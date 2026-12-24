# Turnstile staged rollout (off by default)

The browser uses Cloudflare's managed Turnstile widget, with the public site key in VITE_ARNITE_TURNSTILE_SITE_KEY. No project secrets are committed, exposed in the app bundle, or needed by the browser. Tokens live only in memory, expire locally after four minutes, and are consumed once per attempt. Retry uses a new widget.

See [Supabase CAPTCHA guidance](https://supabase.com/docs/guides/auth/auth-captcha), [Cloudflare explicit rendering](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/) and [Supabase Auth route middleware](https://github.com/supabase/auth/blob/master/internal/api/api.go). The API checks signup, password grant, recover and resend. Verification link/code submission and PKCE/refresh routes are not CAPTCHA-gated. Existing OAuth remains independent. The UI alone is not security enforcement.

Before activation:
1. Merge only once default and configured CI pass, reconcile concurrent auth changes, and ensure rollback access. No production activation from this branch.
2. Use an isolated nonproduction Auth project and Cloudflare test site/secret keys. Configure a production widget bound to approved canonical domains only after consent. Store the production secret exclusively in Supabase Auth Bot and Abuse Protection, never in VITE_ vars, chat, or logs.
3. Rehearse the full flows: mobile sign-in, duplicate/new signup, resend, expired/error retry, recovery, verification by code and original links, GitHub callback/session refresh, staff sign-in and owner recovery. If passkeys are enabled, rehearse options and verification before turning protection on. Direct requests with missing, invalid, expired or replayed proofs must be rejected at Supabase; no client-only claim.
4. Stage frontend site key and verify the real challenge on the canonical auth document under its CSP before enabling server enforcement. A widget alone does not protect direct endpoints. Turn on the matching Supabase secret only after hosted rehearsal; confirm cold and existing browser/PWA recovery and that older clients cannot become locked out. Native packaged clients need compatible builds before server activation.
5. If recovery/sign-in fails, turn off Supabase CAPTCHA enforcement first, then remove the frontend site key and redeploy. Keep rate limits in place. Review privacy notice for Cloudflare processing before activation.

The configured Playwright suite uses mocked network requests and a fake widget **only inside the test fixture**. It proves SDK token wiring, not provider enforcement or hosted delivery.

The independent CI workflow 'Verify isolated native CAPTCHA' uses a disposable loopback GoTrue stack with official public Cloudflare test keys for valid and spent-token responses. Dummy keys and tokens must never be configured on production; this checks native endpoint enforcement, not actual production secret, challenge accessibility or hosted delivery. The provider public widget has no extra permissions: Managed, exact `www.arnite.me`, and no pre-clearance. No VPN or Incognito-based blanket block is intended.

The public dummy always-pass secret accepted a synthetic arbitrary token in initial CI. Negative invalid/duplicate responses are therefore exercised using Cloudflare's separate always-fail and always-spent test keys. Do not mistake the positive test secret for production validation.
