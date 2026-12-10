# The Studio ArnX

Portfolio of Arnav Agarwal, with Firebase sign-up / sign-in and an owner-managed admin panel.

## Run locally
```bash
cp .env.example .env   # fill in the Firebase values
npm install
npm run dev
```

## Test

Use Node 24 and Java 21 or later. The tests use the `demo-arnite` project and start local emulators.

```bash
npm run lint
npm run test:rules
npx playwright install chromium
npm run test:browser
```

To open the app with the local Firebase services, run
`npx firebase emulators:start --project demo-arnite --only auth,firestore` in one terminal
and `npm run dev -- --mode emulator` in another.

## Build
```bash
npm run build     # client build + SSR prerender of the portfolio
npm run preview
```

## Structure
- `src/App.jsx` – portfolio, plus a tiny router that lazy-loads the auth area
- `src/auth/` – sign in, sign up, email verification, password reset, account, admin panel
- `src/lib/` – Firebase init and the router
- `firestore.rules` – the access-control layer (owner / admin / member)
- `vercel.json` – SPA rewrite and security headers
- `public/` – icons, manifest, service worker, SEO files

Auth routes: `/signin`, `/signup`, `/forgot`, `/account`, `/admin`.
Setup, role model and security checklist: see [SECURITY.md](SECURITY.md).
