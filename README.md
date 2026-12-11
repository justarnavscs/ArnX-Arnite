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
