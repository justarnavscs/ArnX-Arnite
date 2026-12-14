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

## Optional browser notifications

Browser alerts are separate from email. After applying the browser-push migration, configure the `ARNITE_PUSH_*` variables from `.env.example` on the Vercel server. Use the exact HTTPS origin (for example `https://www.arnite.me`), the existing Supabase project URL and a server-only service key. Generate and keep one VAPID key pair in the owner's secret store; publish only the public key through the settings API. Key rotation may require browsers to unsubscribe and re-subscribe. Without all settings the opt-in and send controls stay off.

Arnite users who acknowledged the active account policies can opt in under **Account → Browser notifications**. Browser notification permission is requested only after pressing the enable button. Supported endpoint forms are Chromium FCM, Firefox Mozilla Push, and Safari Apple Web Push. On iPhone/iPad, open the Home Screen web app. A browser with a different endpoint is rejected rather than broadening outbound network access. Alert permission can be removed in the same settings or in browser settings. The site keeps routing details and push keys private and removes expired subscriptions when notified by the push service.

The owner sends from **Admin → Browser notification sender**. Choose a published article or a studio update, review the preview and confirm. There is no automatic send when posting, and no email is sent by this tool. Reports count push-service acceptance, not device delivery. A send timeout can be ambiguous; do not assume it is safe to resend. The initial cap is four devices per account, 64 subscribed browsers and one broadcast every five minutes. No push network requests are made by tests.
