# The Studio ArnX

Arnav Agarwal’s portfolio with Supabase email sign-in, account profiles, and an owner-managed admin panel.

## Run locally

Use Node 24. Copy `.env.example` to `.env.local` and set the Supabase project URL and publishable key.

```sh
npm ci
npm run dev
```

## Checks

```sh
npm run lint
npm run build
npx playwright install chromium
npm run test:browser
```

The browser tests use a mocked Supabase API. Vercel deploys the production branch through its GitHub integration. See [SECURITY.md](SECURITY.md) for the backend setup and owner assignment.

### Optional subscriber email

No account is subscribed automatically. Readers choose the newsletter and/or post alerts, confirm a one-time 48-hour email link, and can withdraw either preference without signing in. Campaigns are owner-only: preview the exact plain-text email with the sender/address and a snapshot count, approve it, and continue batches as needed. Post alerts must reference a currently published article. Each batch checks consent again; a campaign expires after 12 hours. “Accepted” is a mail-provider receipt, not proof of inbox delivery. The app does not add tracking pixels or click trackers; keep provider open/click tracking disabled for the sender domain.

Apply the newsletter migration before configuring the production **server-only** variables in `.env.example`. Generate `ARNITE_NEWSLETTER_TOKEN_KEY` with a secure random 32-byte hex generator (e.g. `openssl rand -hex 32`); rotating this key invalidates existing unsubscribe/preference links, so do not change it while publishing without an intentional link migration. `SUPABASE_SECRET_KEY` is a server-side Supabase secret (legacy service-role keys are also supported), never a browser value. Configure and verify a sending domain, a restricted provider API key, an authenticated From address and the operator’s valid postal mailing address in the provider and environment. Only then set `ARNITE_NEWSLETTER_ENABLED=true`. Do not bulk-import addresses or send to any person who has not confirmed their choice.

Data is isolated from site accounts: normalized email, per-topic consent booleans and timestamps, notice version, expiry and hashes for confirmation/rate limits, campaign records and mail-provider receipts. No raw client IP is stored. The owner’s **Clean up expired email records** action removes inactive records older than 30 days, stale rate counters and expired campaign histories older than 90 days; it is not an automated retention job. Unsubscribe takes effect immediately for mail not already submitted to the provider. Authentication, login emails, and account privacy choices do not subscribe anyone to marketing.

## Optional browser notifications

Browser alerts are separate from email. Apply the browser-push migration to Arnite's Supabase project, then set `ARNITE_PUSH_ORIGIN` to the exact HTTPS site origin (for example `https://www.arnite.me`) and set `ARNITE_PUSH_PUBLIC_KEY` and `ARNITE_PUSH_PRIVATE_KEY` to the same VAPID key pair in the Vercel server environment. The sender normally reuses `VITE_SUPABASE_URL` and the server-only `SUPABASE_SECRET_KEY`; explicit `ARNITE_PUSH_SUPABASE_URL` or `ARNITE_PUSH_SUPABASE_SERVICE_KEY` overrides are optional. Point both sender and site at the same database. Keep the private key and Supabase service key out of browser builds and commit history. Only the public key is returned by the settings API. Key rotation may require browsers to unsubscribe and re-subscribe. Redeploy after configuration; until all settings are valid the opt-in and send controls stay off.

Arnite users who acknowledged the active account policies can opt in under **Account → Browser notifications**. Browser notification permission is requested only after pressing the enable button. Supported endpoint forms are Chromium FCM, Firefox Mozilla Push, and Safari Apple Web Push. On iPhone/iPad, open the Home Screen web app. A browser with a different endpoint is rejected rather than broadening outbound network access. Alert permission can be removed in the same settings or in browser settings. The site keeps routing details and push keys private and removes expired subscriptions when notified by the push service.

The owner sends from **Admin → Browser notification sender**. Choose a published article or a studio update, review the preview and confirm. There is no automatic send when posting, and no email is sent by this tool. Reports count push-service acceptance, not device delivery. A send timeout can be ambiguous; do not assume it is safe to resend. The initial cap is four devices per account, 64 subscribed browsers and one broadcast every five minutes. No push network requests are made by tests.

## Portfolio, settings and installation

The site uses React and strict TypeScript for settings, display options, install handling and featured work. Existing editor and account modules remain in JavaScript. Install from /install or change local preferences at /settings. The Android launcher uses the public live URL. A first online load is required for the offline portfolio. Web preferences are local to the current browser profile. Advertising is opt-in.

The production build also checks types, release integrity and the service worker cache list. After building and installing Chromium, use `npm run test:production` for a browser smoke test with production headers. See [Android release instructions](android/README.md).

The alpine background is [a photograph from Unsplash](https://images.unsplash.com/photo-1735507582615-0321c88f6dbb) served locally. The variable fonts are distributed with their licenses in public/licenses.
