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
